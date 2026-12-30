#!/bin/zsh
cd "${0:A:h}"
export PATH="/opt/homebrew/opt/node@22/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
(sleep 1; open "http://localhost:4321") &
exec caffeinate -d node server.js
