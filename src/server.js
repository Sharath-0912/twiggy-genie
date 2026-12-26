// Copyright 2026 Kanthi Sharath Kumar. Licensed under the MIT License.
import { config } from './config.js';
import { createApp } from './app.js';

const { app } = createApp();
app.listen(config.port, config.host, () => {
  console.log(`Twiggy Genie listening on http://${config.host}:${config.port}`);
  console.log(`MCP endpoint: http://${config.host}:${config.port}/mcp`);
});
