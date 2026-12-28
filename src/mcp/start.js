#!/usr/bin/env node
// Start file of the Vortex MCP server: node src/mcp/start.js [--mock] [--port 4700] [--device SERIAL] [--pkg PACKAGE]
// Plain JavaScript, so that an old Node.js or a missing install gives a clear message. Standard output carries only the
// MCP protocol; everything for people goes to standard error.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`[vortex-mcp] Vortex needs Node.js 22.18 or newer. This is ${process.version}.`);
  process.exit(1);
}
try {
  const { main } = await import('./server.ts');
  await main(process.argv.slice(2));
} catch (e) {
  console.error('[vortex-mcp]', e?.code === 'ERR_MODULE_NOT_FOUND' ? `A package is missing. Run "npm install" in the Vortex folder first. (${e.message.split('\n')[0]})` : e);
  process.exit(1);
}
