import { createApp } from "./http/server.js";

const port = Number(process.env.PORT ?? 8787);
createApp().listen(port, () => console.log(`drill backend listening on http://localhost:${port}`));
