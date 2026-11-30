# nodebb-plugin-servicedesk

A Jira-style **service desk** for NodeBB. Admins build **request forms**; people
open requests from a **portal**; each request becomes a real forum topic, built
from the answers, that the support team works on its
[Shotef](https://github.com/emotochat-droid/nodebb-shotef) board. People get
notified in chat through
[Chat Bridge](https://github.com/heknon/nodebb-chatbridge), and AI clients can
fill the same forms through [nodebb-mcp](https://github.com/heknon/nodebb-mcp).

| Portal | Form | Shotef board |
| --- | --- | --- |
| ![Portal](docs/screenshots/01-portal-home.png) | ![Form](docs/screenshots/02-request-form.png) | ![Board](docs/screenshots/09-shotef-board.png) |

## What it does

- **Portals**, e.g. *IT Help* or *People & HR*. Each has its own key prefix,
  so requests are numbered `IT-1`, `IT-2`, `HR-1`…
- **Request types** are form templates built in the ACP with a live preview.
  - **Field types:** short text, long text (markdown), number, dropdown,
    multiple choice, yes/no, date, email and link.
  - **Each field can be** required, carry help text and a placeholder, or be
    shown only when an earlier field has a given answer (e.g. "Operating
    system" only when the system is "Laptop").
  - **Options set priority:** a dropdown option can raise the request's
    priority (e.g. *I can't work* → urgent).
  - **Support-only answers:** a field can be marked support-only. Its answer
    (an asset tag, a phone number) stays out of the topic and is shown only to
    the reporter and the people working the request.
  - **Versioned forms:** editing a form bumps its version, and earlier
    requests still render against the version they were filled with.
- **Two kinds of request:**
  - **Public.** A normal forum topic made from the answers: a table of the
    short answers, then the long ones. Anyone who can read the category finds
    it in search, so the next person with the same problem finds the answer.
  - **Private.** Visible only to the reporter, administrators and global
    moderators, the category's moderators, the portal's agent groups, and the
    Shotef team that works the category (see [Privacy](#private-requests)).
- **"Maybe already answered":** while someone types a summary, the form suggests
  existing topics, solved Q&A first.
- **My requests** lists your requests with their stage (Received / In progress /
  Waiting for you / Closed) and filters for open and closed.
- **A request panel on the topic** shows the key, type, status and the
  support-only answers (to those allowed to see them). The reporter, while the
  request is open, and the support team can edit the answers. The first post is
  rebuilt from them and the change lands in the Shotef ticket's history.
- `/servicedesk/r/IT-12` jumps to a request by its key. Keys also show next to
  titles in topic lists.

## Screenshots

| | |
| --- | --- |
| ![Request sent](docs/screenshots/03-request-sent.png) Request sent, with its key | ![My requests](docs/screenshots/04-my-requests.png) My requests |
| ![Agent view](docs/screenshots/06-public-request-agent-view.png) A public request as the agent sees it: support-only answers in the panel, the rest in the post | ![Other user](docs/screenshots/07-public-request-other-user.png) The same request as another member: no support-only answers |
| ![Private request](docs/screenshots/05-private-request-reporter.png) A private request, seen by its reporter | ![Private category](docs/screenshots/08-private-category-other-user.png) The private category for anyone else: empty |
| ![Ticket modal](docs/screenshots/10-shotef-ticket-modal.png) The Shotef ticket with the request's answers | ![Form builder](docs/screenshots/11-acp-form-builder.png) ACP form builder with live previews |
| ![Routing](docs/screenshots/12-acp-details-routing.png) Request type: category, visibility, Shotef team, title template | ![Dark skin](docs/screenshots/14-dark-skin-request.png) Bootswatch dark skins |

## How a request flows

```
portal form ──POST /requests──▶ validate against the type (lib/schema.js)
                                   │
                                   ├─ key IT-n, title from the template, markdown body
                                   │   (support-only answers left out)
                                   ▼
                       topics.post() in the type's category
                                   │  filter:topic.create copies type / key / priority / team
                                   │  onto the topic hash
                                   ▼
          Shotef action:topic.save → Store.enqueue → filter:shotef.enqueue
                                   │  Service Desk answers: priority from the answers,
                                   │  the type's team (if it owns the category)
                                   ▼
                    card on the team's board (filter:shotef.cards adds key,
                    type, private badge and the fields marked "on card")
                                   │
     notification "Your request IT-n was received" (type servicedesk)
                                   └──▶ Chat Bridge relays it as a DM
```

The answers are stored structured in `servicedesk:request:<tid>`. The topic is
just their readable copy.

## Private requests

NodeBB's category privileges are all or nothing: whoever can read a category
reads every topic in it. A request type marked **private** therefore makes its
whole category a *private request category*. Use a category of its own for
private types. Every read path NodeBB has is narrowed to the reporter plus the
agents:

| Path | How |
| --- | --- |
| topic page, its API, sockets, RSS (`privileges.topics.canRead`) | `filter:privileges.topics.get` |
| recent, popular, unread, tags, profiles | `filter:privileges.topics.filter` |
| search, post lists, category teasers | `filter:privileges.posts.filter` |
| category page and its counters | `filter:category.topics.get`, `filter:category.get` |
| notifications to watchers and followers | `filter:notification.push` |
| single posts (`/api/v3/posts/:pid`, `/summary`, `/raw`), `/post/:pid` redirect, post sockets | `privileges.posts.get` / `posts.can` / `topics.can` are wrapped at startup: they have no topic-aware hook |
| guests, crawlers, federation | saving a private type rescinds `find` / `read` / `topics:read` for `guests`, `spiders` and `fediverse` on its category |

Agents are administrators and global moderators, the category's moderators,
members of the portal's **agent groups** (NodeBB groups, set on the portal), and
members of any Shotef team that owns the category.

Known limits:
- The category list (`/categories`) still counts every topic in a private
  category. The category page itself counts only what you can see.
- The ACP's own "Manage → Topics" is admin-only and shows everything, as it
  should.

## Integrations

Everything is optional and goes through hooks, so each plugin works without the
others.

**Shotef** fires, and Service Desk answers:

| Hook | Service Desk adds |
| --- | --- |
| `filter:shotef.enqueue` `{ tid, cid, uid, teamId, priority }` | the type's team (when it owns the category; that settles a shared category's intake) and the priority the answers map to |
| `filter:shotef.cards` `{ cards, teamId, uid }` | `card.extra.badges` (key, type, *Private*) and `card.extra.fields` (fields marked "on the board card") |
| `filter:shotef.ticket` `{ ticket, tid, uid }` | `ticket.extra.sections`: every answer, support-only ones marked |

Service Desk fires, and Shotef answers:

| Hook | Used for |
| --- | --- |
| `filter:shotef.query.publicStatuses` `{ tids, statuses }` | the stage shown on My requests and the request panel |
| `filter:shotef.query.agentCids` `{ uid, cids, allowed }` | Shotef team members are agents of the categories their team owns |
| `action:shotef.external.event` `{ tid, uid, action, note }` | "Request fields edited: …" in the ticket's history |

Without Shotef, the stage falls back to *Open*, or *Closed* when the topic is
solved (Q&A) or locked.

**Chat Bridge** relays the `servicedesk` notification ("Your request IT-12 was
received") as the *Service Desk: request received* event, on by default. Stage
changes, replies and team notices come through Shotef and NodeBB as before.

**nodebb-mcp** offers `list_request_types`, `get_request_form` (the form as
JSON Schema), `get_request`, `list_my_requests`, and, with public writes on,
`submit_request` and `update_request`.

## HTTP API (`/api/v3/plugins/servicedesk/…`)

All routes go through NodeBB's `setupApiRoute`, so API tokens work and cookie
writes are CSRF-checked. Responses use NodeBB's `{ status, response }` envelope.

| Route | Does | Who |
| --- | --- | --- |
| `GET /ping` | `{ ok, uid }` as authenticated | anyone |
| `GET /portals` | Portals with the types the caller may open (`topics:create` in the type's category) | anyone |
| `GET /types/:id` | One form: fields, `jsonSchema`, portal, category, `canSubmit` | anyone |
| `GET /suggest?q=` | Up to 5 existing topics, solved first | anyone (results follow read privileges) |
| `POST /requests` `{ typeId, values }` | Open a request → `{ tid, key, slug, title, private, priority }` | signed-in users allowed to post in the category |
| `GET /requests` | The caller's own requests | signed-in users |
| `GET /requests/:tid`, `GET /requests/key/:key` | One request; support-only answers for the reporter and agents | whoever can read the topic |
| `PUT /requests/:tid/fields` `{ values }` | Change answers (only the keys sent; `null` clears) | the reporter while open, agents |
| `GET /admin` · `PUT/DELETE /admin/portals/:id` · `PUT/DELETE /admin/types/:id` | Configuration | administrators |

Validation errors name the field: `"System has a value that is not one of its options."` (400).

## Install

```bash
cd /path/to/nodebb
npm install github:heknon/nodebb-servicedesk
./nodebb activate nodebb-plugin-servicedesk
./nodebb build && ./nodebb restart
```

Then go to **ACP → Plugins → Service Desk**. Create a portal, then a request
type: pick the category its topics go to, public or private, the Shotef team,
and the fields. Add **Service desk** to the navigation (ACP → Settings →
Navigation) to link `/servicedesk`.

## Development

```bash
npm test                        # unit tests: schema + privacy, no forum needed
SD_MASTER_TOKEN=… node dev/seed-demo.mjs   # demo portals, forms, people and requests on a dev forum
```

Server changes (`lib/`, `library.js`) need a NodeBB restart. Client changes
(`public/`, `templates/`) and language files need `./nodebb build` and then a
restart. See [CLAUDE.md](./CLAUDE.md) for the cloud-container specifics.

```
library.js          hooks + routes
lib/schema.js       forms: validation, conditions, title/body rendering, JSON Schema (pure)
lib/store.js        portals, types (versioned), requests, keys
lib/requests.js     submit / read / edit / my requests / suggestions
lib/privacy.js      private request categories
lib/integration.js  Shotef hooks, both directions
lib/api.js          HTTP API
public/js/form.js   the form renderer (portal, edit dialog, ACP preview)
public/js/client.js portal pages, request panel, keys in topic lists
public/js/admin.js  ACP: portals, types, form builder
```

## License

MIT
