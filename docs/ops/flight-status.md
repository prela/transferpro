# Flight status

The live source is read when the process starts. Unset or blank is `none`. `none` asks nothing. Landing times and expected arrivals that are already stored stay. The office still records and clears a landing time by hand.

To stop the source, set `FLIGHT_STATUS=none`, then restart or deploy the app. Nothing is deleted.

The only accepted value is `none`. Any other value fails boot, and the message does not repeat the value. The real airport code and the page address are not part of this switch.
