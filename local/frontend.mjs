// Serves the site. Its pages are rendered here as well as in the browser, and both use the API address the site was
// built with, http://localhost:API_PORT. In this container nothing listens there, so this passes it on to the API.
import { spawn } from "node:child_process";
import { connect, createServer } from "node:net";

createServer(client => {
  // The API shares MySQL's network
  const api = connect(3000, "mysql");
  client.pipe(api).pipe(client);
  client.on("error", () => api.destroy());
  api.on("error", () => client.destroy());
}).listen(Number(process.env.API_PORT));

const site = spawn("node", ["node_modules/next/dist/bin/next", "start", "--port", "80"], { stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => site.kill(signal));
site.on("exit", code => process.exit(code ?? 0));
