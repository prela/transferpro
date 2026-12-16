import fs from 'node:fs'

import { workerUsedLoaders } from './worker-used-loaders.mjs'

/**
 * ADR-0050. A function exported from a module's index.ts that takes a
 * tenant transaction and no Actor is a reader the HTTP layer can call
 * without a role check. The rule is an error. `workerUsedLoaders` is the
 * exception: those loaders have no actor because a job calls them.
 *
 * The name is enough. A parameter called `transaction`, or annotated
 * `TenantTransaction`, is the tenant transaction. A parameter called
 * `actor`, or annotated with a type ending in `Actor`, is the Actor.
 * A bare `role` string is not an Actor. A `TenantTransaction` that appears
 * only as a parameter of a nested callback type is not this function's
 * transaction (`askFlightLandings`, `handleMailOutboxJob`).
 */

const EXEMPT = new Set(workerUsedLoaders)

/** @type {Map<string, Set<string>>} */
const indexNames = new Map()

export const exportedReaderActor = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      missingActor: 'Exported {{name}} takes a tenant transaction and no Actor. A function on the public entry checks its own allow-list, unless it is a worker-only loader (ADR-0050).',
    },
  },
  create(context) {
    const filename = normalize(context.filename ?? '')
    if (isTestFile(filename))
      return {}
    const located = locateModule(filename)
    if (!located)
      return {}

    /** @type {{ name: string, params: import('estree').Node[], node: import('estree').Node }[]} */
    const exportedHere = []
    /** @type {Map<string, { params: import('estree').Node[], node: import('estree').Node }>} */
    const locals = new Map()
    /** @type {Set<string>} */
    const reexported = new Set()

    /**
     * @param {string} name
     * @param {import('estree').Node[]} params
     * @param {import('estree').Node} node
     */
    function rememberExport(name, params, node) {
      exportedHere.push({ name, params, node })
    }

    /**
     * @param {import('estree').Node} node
     */
    function functionParams(node) {
      if (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression' || node.type === 'FunctionDeclaration')
        return node.params
      return null
    }

    return {
      FunctionDeclaration(node) {
        if (!node.id)
          return
        if (node.parent?.type === 'ExportNamedDeclaration')
          return
        locals.set(node.id.name, { params: node.params, node })
      },
      VariableDeclarator(node) {
        if (node.id.type !== 'Identifier' || !node.init)
          return
        const params = functionParams(node.init)
        if (!params)
          return
        if (node.parent?.parent?.type === 'ExportNamedDeclaration')
          return
        locals.set(node.id.name, { params, node: node.id })
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type')
          return
        const declaration = node.declaration
        if (declaration?.type === 'FunctionDeclaration' && declaration.id)
          rememberExport(declaration.id.name, declaration.params, declaration)
        if (declaration?.type === 'VariableDeclaration') {
          for (const item of declaration.declarations) {
            if (item.id.type !== 'Identifier' || !item.init)
              continue
            const params = functionParams(item.init)
            if (params)
              rememberExport(item.id.name, params, item.id)
          }
        }
        if (node.source)
          return
        for (const spec of node.specifiers) {
          if (spec.type !== 'ExportSpecifier' || spec.exportKind === 'type')
            continue
          if (spec.local.type === 'Identifier')
            reexported.add(spec.local.name)
        }
      },
      'Program:exit': function () {
        const published = located.isIndex ? null : namesFromIndex(located.indexPath)
        const seen = new Set()
        for (const item of exportedHere)
          report(item.name, item.params, item.node, published, seen)
        for (const name of reexported) {
          const local = locals.get(name)
          if (local)
            report(name, local.params, local.node, published, seen)
        }
      },
    }

    /**
     * @param {string} name
     * @param {import('estree').Node[]} params
     * @param {import('estree').Node} node
     * @param {Set<string> | null} published null when this file is the module index
     * @param {Set<string>} seen
     */
    function report(name, params, node, published, seen) {
      if (seen.has(name) || EXEMPT.has(name))
        return
      if (published && !published.has(name))
        return
      seen.add(name)
      if (!params.some(param => takesTransaction(param)))
        return
      if (params.some(param => mentions(param, /\bactor\b|Actor\b/)))
        return
      context.report({ node, messageId: 'missingActor', data: { name } })
    }

    /**
     * @param {import('estree').Node} node
     * @param {RegExp} pattern
     */
    function mentions(node, pattern) {
      return pattern.test(context.sourceCode.getText(node))
    }

    /**
     * A direct parameter named `transaction`, or annotated `TenantTransaction`,
     * including a property of an object parameter. A callback parameter inside
     * that type is the callback's transaction, not this function's.
     *
     * @param {import('estree').Node} param
     */
    function takesTransaction(param) {
      const id = param.type === 'AssignmentPattern' ? param.left : param
      if (id?.type === 'Identifier' && id.name === 'transaction')
        return true
      if (id?.type === 'Identifier' && annotationHasTransaction(id.typeAnnotation))
        return true
      if (param.type === 'ObjectPattern') {
        if (annotationHasTransaction(param.typeAnnotation))
          return true
        return param.properties.some(property =>
          property.type === 'Property'
          && property.key?.type === 'Identifier'
          && property.key.name === 'transaction'
          && property.value?.type !== 'ArrowFunctionExpression'
          && property.value?.type !== 'FunctionExpression',
        )
      }
      return false
    }

    /**
     * @param {import('estree').Node | null | undefined} annotation
     */
    function annotationHasTransaction(annotation) {
      if (!annotation)
        return false
      return typeNodeHasTransaction(annotation.typeAnnotation ?? annotation)
    }

    /**
     * @param {import('estree').Node | null | undefined} node
     */
    function typeNodeHasTransaction(node) {
      if (!node)
        return false
      if (node.type === 'TSTypeReference') {
        if (node.typeName?.type === 'Identifier' && node.typeName.name === 'TenantTransaction')
          return true
        return (node.typeArguments?.params ?? []).some(typeNodeHasTransaction)
      }
      if (node.type === 'TSUnionType' || node.type === 'TSIntersectionType')
        return node.types.some(typeNodeHasTransaction)
      if (node.type === 'TSArrayType')
        return typeNodeHasTransaction(node.elementType)
      if (node.type === 'TSParenthesizedType')
        return typeNodeHasTransaction(node.typeAnnotation)
      if (node.type === 'TSTypeLiteral')
        return node.members.some(memberHasTransaction)
      // The callback's own parameters are not this function's transaction.
      if (node.type === 'TSFunctionType')
        return typeNodeHasTransaction(node.returnType?.typeAnnotation)
      return false
    }

    /**
     * @param {import('estree').Node} member
     */
    function memberHasTransaction(member) {
      if (member.type === 'TSMethodSignature' || member.type === 'TSCallSignatureDeclaration')
        return typeNodeHasTransaction(member.returnType?.typeAnnotation)
      if (member.type !== 'TSPropertySignature')
        return false
      const inner = member.typeAnnotation?.typeAnnotation
      if (member.key?.type === 'Identifier' && member.key.name === 'transaction' && inner?.type !== 'TSFunctionType')
        return true
      return typeNodeHasTransaction(inner)
    }
  },
}

/**
 * @param {string} filename
 */
function normalize(filename) {
  return `/${filename.replaceAll('\\', '/')}`.replaceAll(/\/+/g, '/')
}

/**
 * @param {string} filename
 */
function isTestFile(filename) {
  const base = filename.split('/').pop() ?? ''
  return /\.(?:test|spec)\.[cm]?[jt]s$/.test(base)
}

/**
 * @param {string} filename
 * @returns {{ isIndex: boolean, indexPath: string } | null} The module index, or null when the file is outside a module.
 */
function locateModule(filename) {
  const marker = '/server/modules/'
  const at = filename.lastIndexOf(marker)
  if (at < 0)
    return null
  const rest = filename.slice(at + marker.length)
  const [moduleName, ...tail] = rest.split('/')
  if (!moduleName || tail.length === 0)
    return null
  const isIndex = tail.length === 1 && /^index\.[cm]?[jt]s$/.test(tail[0])
  // The path eslint reports is absolute. A relative fixture path is only
  // used for an index file, which does not need to read the disk.
  const indexPath = `${filename.slice(0, at)}/server/modules/${moduleName}/index.ts`
  return { isIndex, indexPath }
}

/**
 * @param {string} indexPath
 * @returns {Set<string>} Value names exported from that module's public entry.
 */
function namesFromIndex(indexPath) {
  const cached = indexNames.get(indexPath)
  if (cached)
    return cached
  /** @type {Set<string>} */
  const names = new Set()
  let text = ''
  try {
    text = fs.readFileSync(indexPath, 'utf8')
  }
  catch {
    indexNames.set(indexPath, names)
    return names
  }
  const blocks = /export\s+(type\s+)?\{([^}]+)\}/g
  for (const match of text.matchAll(blocks)) {
    if (match[1])
      continue
    for (const part of match[2].split(',')) {
      const trimmed = part.trim()
      if (!trimmed || trimmed.startsWith('type '))
        continue
      const local = trimmed.split(/\s+as\s+/)[0]?.trim()
      if (local && /^[\w$]+$/.test(local))
        names.add(local)
    }
  }
  for (const match of text.matchAll(/export\s+(?:async\s+)?function\s+([\w$]+)/g)) {
    if (match[1])
      names.add(match[1])
  }
  for (const match of text.matchAll(/export\s+(?:const|let|var)\s+([\w$]+)/g)) {
    if (match[1])
      names.add(match[1])
  }
  indexNames.set(indexPath, names)
  return names
}
