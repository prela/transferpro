# Flight status

The live source is read when the process starts. Unset or blank is `none`. `none` asks nothing.

`arrivals-page` reads the public arrivals page. It needs `FLIGHT_STATUS_AIRPORT` and `FLIGHT_STATUS_PAGE_URL`. The process does not boot without both, and the message does not repeat either value. Those two values stay in the server environment.

To stop the source, set `FLIGHT_STATUS=none`, then restart or deploy the app. Nothing is deleted. The screens keep the last stored landing times and expected arrivals. Once an expected arrival is more than 30 minutes past and no landing time is stored, they show "nije potvrđeno" / "not confirmed". The office still records and clears a landing time by hand.

Any other value fails boot, and the message does not repeat the value.
