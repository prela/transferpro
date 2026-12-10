# 634 Node 24.24.0

Out of scope: dependency bumps other than the locked Node runtime, Coolify redeploy, Docker Engine on the host, and the npm `undici` override.

## Decisions

- Node is `24.24.0` in `devEngines.runtime.version`, `.nvmrc`, every CI `setup-node` pin (`ci.yml`, `agent-guard.yml`, `pr-text.yml`), and both Dockerfile stages. The image is `node:24.24.0-bookworm-slim` pinned to the registry index digest `sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8`.
- `engines.node` is `^22.24.0 || ^24.24.0 || >=26.15.0`. The 22 and 26 alternatives move to the patched releases of the same day. No owner comment asked for the smaller diff that would leave them. This app runs only 24.x, so those alternatives do not change the runtime. pnpm does not enforce `engines` (`engine-strict` is unset).
- The lockfile's `node@runtime` entry moves with `devEngines.runtime.version`. `pnpm install --frozen-lockfile` rejects a package.json runtime pin that disagrees with that entry, so leaving `pnpm-lock.yaml` untouched would fail CI and the image build. The diff is only that runtime: version, tarball URLs, and integrity. No package range moved. Integrity values are the Node `SHASUMS256.txt` hashes in SRI form. The same conversion reproduces the previous `24.22.3` integrities.

## Node 24.24.0 CVEs

The release is https://nodejs.org/en/blog/vulnerability/december-2026-security-releases. The issue records the exposure check at `7356ff2`. None of the listed CVEs is reachable on this runtime as the code stands: no HTTP/2 server, no TLS server, no public-key PEM parsing, no Permission Model, no outbound proxy, and outbound HTTPS uses DNS host names. The proxy in front of the container is assumed to terminate TLS. The bump still ships because the pin should sit on the current security release, and that judgement depends on the proxy and on transitive code that was not audited.

## Checks

1. `git grep 24.22.3` outside `pnpm-lock.yaml` and `docs/handoff` is empty. The lockfile no longer contains `24.22.3` either. `docs/handoff/576-node-better-auth-pnpm.md` still names the previous pin, which is the record of that change.
2. Image `transferpro:634-node` built. The build stage ran `pnpm install --frozen-lockfile` (`Lockfile is up to date, resolution step is skipped`, `Lockfile passes supply-chain policies`, `Downloading node@runtime:24.24.0`) and `pnpm exec nuxi build` (`Build complete`).
3. `docker run --rm --entrypoint node transferpro:634-node --version` printed `v24.24.0`. CI `setup-node` pins are `24.24.0`; the version line in the CI log appears when the workflow runs.
4. The container started (`Listening on http://0.0.0.0:3010`) and `GET /api/ready` returned `200` with `{"status":"ok"}`. The same probe the Dockerfile `HEALTHCHECK` runs, executed in the container, also printed `200`. Mail stayed off: `MAILER=console`, `ALLOW_CONSOLE_MAILER=1`, and an empty `RESEND_API_KEY`. The process used the host network so the local database URLs resolved. Port 3010 avoided a listener already on 3000.
5. `git diff --stat pnpm-lock.yaml` is not empty. See the lockfile decision above. The stat is 54 lines, all inside the `node@runtime` pin.
6. On 10.12.2026 the registry index digest of `node:24.24.0-bookworm-slim` (`Docker-Content-Digest`, `application/vnd.oci.image.index.v1+json`) was `sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8`. The same digest was read again after the image build, before the pull request.
