# homes-plugin

A ChatGPT plugin that will find US homes matching any criteria.

Right now this is the to-do sample from OpenAI's
[MCP server and UI quickstart](https://developers.openai.com/plugins/build/app-quickstart),
used to confirm the setup works. The homes features are not built yet.

## Run it

Needs Node.js 22.6 or later.

```bash
npm install
npm start
```

The server listens at http://localhost:8787/mcp.

## Test it locally

With the server running, open MCP Inspector in a second terminal:

```bash
npx @modelcontextprotocol/inspector@latest
```

Select **Streamable HTTP**, enter `http://localhost:8787/mcp`, and connect.
