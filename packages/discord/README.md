# @draeven/discord

Draeven's Discord client: gateway session, REST, interactions, and intents. Built with `ws` + `fetch` — not discord.js.

You normally use this through [`@draeven/core`](https://www.npmjs.com/package/@draeven/core). Import it directly only when you need low-level gateway or REST helpers.

```bash
npm install @draeven/discord
```

`@draeven/discord` is **0.1.5**. `intentsFor(...events)` chooses bits from Draeven event names (`memberJoin`, `message`). `intentBits(...names)` ORs intent names (`guildMembers`, `messageContent`). Privileged intents still need the portal toggle.

```ts
import { DiscordClient, intentBits, intentsFor } from "@draeven/discord";

const client = new DiscordClient({
  token: process.env.DISCORD_TOKEN!,
  intents: intentsFor("memberJoin", "message"),
  // intents: intentBits("guilds", "guildMembers", "guildMessages", "messageContent"),
});

await client.start();
```
