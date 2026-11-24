# Quikpair ERP — ChatGPT plugin

The package OpenAI's plugin portal (platform.openai.com/plugins) takes. It points ChatGPT at the AI connector
(`https://erp.quikpair.com/mcp`, docs/26) with OAuth and dynamic client registration; the tools come from the server,
so tool changes need no new package. Metadata changes (text, icons, test cases) need a new version.

Make the zip (files at its root, no folder):

```bash
cd chatgpt-plugin && zip -r ../quikpair-erp-plugin.zip plugin.json mcp.json assets
```

Then on the portal: **Upload plugin** → fix any findings → **MCPs**: verify the domain (put the token in
`OPENAI_APPS_CHALLENGE` in `/etc/billing/billing.env` and restart; it is served at
`/.well-known/openai-apps-challenge`) → **Review details** (a test login without 2-step codes, a demo video URL,
release notes) → **Submit for review**. After approval, **Publish plugin**.

The icon is `docs/play-store/icon-512.png`.
