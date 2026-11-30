# CLAUDE.md — working on nodebb-servicedesk in a cloud container

The forum, Redis and the operational traps are shared with the sibling repos:
read `/home/user/nodebb-shotef/CLAUDE.md` (Redis persistence, build vs restart,
the npm-install symlink clobber, out-of-process cache staleness) and
`/home/user/nodebb-mcp/CLAUDE.md` (`e2e/forum.sh`, tokens, the e2e seed).

| Thing | Path / value |
| --- | --- |
| This repo | `/home/user/nodebb-servicedesk` |
| Symlink NodeBB loads | `/home/user/NodeBB/node_modules/nodebb-plugin-servicedesk` → this repo (re-create after any `npm install` in NodeBB) |
| Forum | <http://127.0.0.1:4567>, admin `admin` / `Test1234!` |
| Demo people (dev/seed-demo.mjs) | `dana`, `yossi` (reporters), `omer`, `maya` (IT Operations), `noa` (People Ops), password `Demo-pass-1234!` |

## Fresh container

```bash
cd /home/user/nodebb-mcp && npm ci && npm run build && bash e2e/forum.sh provision && node e2e/seed.mjs
ln -sfn /home/user/nodebb-servicedesk /home/user/NodeBB/node_modules/nodebb-plugin-servicedesk
cd /home/user/NodeBB && ./nodebb activate nodebb-plugin-servicedesk
cd /home/user/nodebb-mcp && bash e2e/forum.sh build
cd /home/user/nodebb-servicedesk && SD_MASTER_TOKEN=$(node -p "require('/home/user/nodebb-mcp/e2e/.fixture.json').tokens.master") node dev/seed-demo.mjs
```

## Loop

- `lib/`, `library.js`: `bash /home/user/nodebb-mcp/e2e/forum.sh restart`.
- `public/`, `templates/`, `languages/`: `bash /home/user/nodebb-mcp/e2e/forum.sh build` (removes stale bundles, builds in series mode, restarts).
- Unit tests: `npm test`. Integration: nodebb-mcp's `node --test tests/e2e/servicedesk.e2e.test.js` (it creates and removes its own portal, types and category).

## Things that bit

- The markdown plugin strips raw HTML: a `<sub>` in the generated body shows up
  as literal text. Keep the body pure markdown.
- NodeBB's single-post reads (`privileges.posts.get`, `posts.can`, `topics.can`)
  have no topic-aware hook; `lib/privacy.js` wraps them. Check
  `GET /api/v3/posts/:pid` as an outsider after any privacy change.
- A request's routing must be on the topic hash before Shotef enqueues it
  (`action:topic.save` fires inside `topics.post`), hence `filter:topic.create`.
- To re-render demo posts after changing the body format, purge the demo topics
  (`DELETE /api/v3/topics/:tid`; the purge hook drops the request records), reset
  `servicedesk:portal:<id>:seq` and re-run the seed.
