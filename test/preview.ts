// Shows the cards outside ChatGPT: a stand-in chat page that runs a real search and passes the result to the cards.
// Run the server, then: npm run preview, and open http://localhost:8791/?stage=sample or ?stage=results (add &theme=dark, or &loose so browser test tools can click inside the card)
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const api = process.env.SERVER ?? "http://localhost:8787/mcp";
const wishes = ["Good light"]; // made-up research below, so the preview shows every kind of label
const criteria = { near: { label: "Logan Square", latitude: 41.9231, longitude: -87.7093 }, radius_miles: 2, kind: "house", min_bedrooms: 3, garage: true, basement: "unfinished" };

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x"), stage = url.searchParams.get("stage") ?? "sample", theme = url.searchParams.get("theme") ?? "light";
  const client = new Client({ name: "preview", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(api)));
  const html = ((await client.readResource({ uri: "ui://nespresso/homes.html" })).contents[0] as any).text;
  if (url.pathname === "/card") { // as strict as the frame ChatGPT uses: no network except images from our server
    res.writeHead(200, { "content-type": "text/html", "content-security-policy": `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src ${new URL(api).origin} https://basemap.nationalmap.gov data:` }).end(html); return client.close(); }
  const found = (await client.callTool({ name: "search_homes", arguments: { criteria, wishes, user_asked_for_matches: true, purpose: stage === "sample" ? "sample" : "list" } })) as any;
  const ids = found.structuredContent.homes.map((h: any) => h.id);
  const result = await client.callTool({ name: "show_homes", arguments: {
    stage, home_ids: stage === "sample" ? ids.slice(0, 4) : ids, criteria, wishes, reading: stage === "sample" ? "I read \"somewhere for a kiln\" as a garage and an unfinished basement." : "2316 N Sawyer Ave stands out: it is for sale, and has a garage and an unfinished basement.",
    // made-up research, so the preview shows every kind of label
    ...(stage === "results" ? { findings: [{ home_id: ids[0], wish: "Good light", verdict: "yes", note: "Preview text, not a real finding", source_url: "https://example.com" }, { home_id: ids[1], wish: "Good light", verdict: "unclear", note: "Nothing found online" }],
      listings: [{ home_id: ids[2], status: "for_sale", price: 899000, source_url: "https://example.com" }] } : { findings: ids.slice(0, 4).map((id: string) => ({ home_id: id, wish: "Good light", verdict: "yes", note: "Preview text, not a real finding", source_url: "https://example.com" })) }),
  } });
  await client.close();
  res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Card preview</title>
<style>:root{color-scheme:${theme === "dark" ? "dark" : "light"}}body{margin:0;padding:16px;font:14px system-ui;background:${theme === "dark" ? "#212121;color:#eee" : "#fff"}}iframe{display:block;width:100%;max-width:720px;margin:0 auto;border:0;height:300px}pre{max-width:720px;margin:12px auto;white-space:pre-wrap}</style>
<iframe id="f" sandbox="allow-scripts${url.searchParams.has("loose") ? " allow-same-origin" : ""}" src="/card"></iframe><pre id="log"></pre>
<script>const result=${JSON.stringify(result).replace(/</g, "\\u003c")};
addEventListener("message",(e)=>{const m=e.data,f=document.getElementById("f"),send=(x)=>f.contentWindow.postMessage({jsonrpc:"2.0",...x},"*");
if(m.method==="ui/initialize")send({id:m.id,result:{protocolVersion:m.params.protocolVersion,hostInfo:{name:"preview",version:"1"},hostCapabilities:{},hostContext:{theme:"${theme === "dark" ? "dark" : "light"}"}}});
else if(m.method==="ui/notifications/initialized")send({method:"ui/notifications/tool-result",params:result});
else if(m.method==="ui/notifications/size-changed")f.style.height=m.params.height+"px";
else if(m.id!=null){document.getElementById("log").textContent+=m.method+": "+(m.params.url||m.params.content?.[0]?.text)+"\\n";send({id:m.id,result:{}})}});</script>`);
}).listen(8791, "127.0.0.1", () => console.log("Preview on http://localhost:8791"));
