# Utah ballot data

A free, keyless copy of nonpartisan Utah election data as JSON and GeoJSON files, made by the Ballot Data API
project. Site: https://almapeterson.github.io/ballot-data/

- Districts (with simplified maps), elections, seats and current holders, candidates on the ballot, and an
  issue framework. Every fact has a source. See `v1/sources.json`.
- Nonpartisan: facts only. No recommendations, endorsements or rankings.
- Only candidates confirmed on the official ballot list are included. Incumbents and issue positions appear only
  after review.
- Shapes match the live API where possible. `v1/manifest.json` lists every file with its size and SHA-256.
- `lookup.js` and `index.html` find a map point's districts in the browser. Nothing is sent to any server.

Maps are simplified by up to about 10 meters. Near a district line the result can be wrong; `lookup.js` adds a
`near_boundary` warning within 50 meters. Near a line, confirm with the official lookup at
https://votesearch.utah.gov. A voter's ballot is set by their registration record: confirm at https://vote.utah.gov.

To cite: "Ballot Data API static copy, data version <data_version from v1/manifest.json>, retrieved <date>".

This folder is generated. Do not edit the JSON by hand; changes are overwritten by the next `ballot publish`.
