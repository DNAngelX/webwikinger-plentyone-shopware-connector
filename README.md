# Webwikinger Shopware Connector for PlentyONE

A GPLv3 connector for PlentyONE and Shopware 6. The current development
snapshot contains administrative setup drafts and the image preparation
rules. The setup flow can validate and store multiple immutable revisions
through the PlentyONE UI, REST API or MCP. A draft can be inspected before
it is used to configure a live connection.

## Install the PlentyONE development snapshot

Add this repository as a Git source under **Data & Plugins → Plugins → Git**.
It contains `plugin.json` at the repository root. Install the plugin in a
test plugin set and run a complete deploy. The administrative entry is
**Setup → Markets → Shopware** in the account's assigned backend plugin set.
The API uses the PlentyONE OAuth bearer token of a backend administrator.

The REST prefix is `/rest/webwikinger-shopware/v1`.

| Method and suffix | Result |
| --- | --- |
| `GET /health` | Identifies the running plugin API and operations |
| `POST /setup/preview` | Normalized configuration, revision and prerequisites |
| `POST /setup/drafts` | Save an immutable revision of the configuration |
| `GET /setup/drafts` | Paginated draft list, optionally filtered by connection key |
| `GET /setup/drafts/{revision}` | Retrieve the full configuration for one revision |

Example setup request body:

```json
{
  "connectionKey": "shopware-test",
  "label": "Shopware test",
  "shopwareUrl": "https://shopware.example.org",
  "plentyClientId": 1,
  "jobs": { "products": true, "images": true }
}
```

Connection drafts contain no credentials. Direct transport uses HTTPS. A
LAN relay draft can also describe a private HTTP target for a worker in the
shop network. Live connections, relay jobs, product and order synchronization,
and migration are still under development.

## MCP

`cd mcp && npm ci` installs the MCP adapter. Start it with
`node /absolute/path/to/mcp/server.mjs` as a stdio server from your MCP client.
Set `PLENTY_CONNECTOR_URL` to the HTTPS origin of the PlentyONE system and
provide a current OAuth token as `PLENTY_CONNECTOR_TOKEN` through the client's
secret configuration. Four tools cover preview, save, get and list.

## Development

Run `php tests/domain.php` for normalization, revision and image work tests.
Use `node --check ui/setup.js` and `node --check mcp/server.mjs` to check the
browser-side code and MCP adapter respectively. PlentyONE's full plugin build
is required to validate the platform integrations.

The source is licensed under GNU GPL version 3. See [LICENSE](LICENSE).
