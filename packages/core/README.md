# @draeven/core

Developer API for Draeven bots: commands, options, embeds, pieces, polls, Components V2, and `Start`.

```bash
npm install @draeven/core
```

```ts
import { Start, command, user } from "@draeven/core";

export const greet = command(
  "greet",
  "Greets someone",
  { who: user("Who?") },
  async (ctx) => {
    const { who, author, getUser, reply } = ctx;
    return reply(`Hello ${(who ?? getUser(author)).name}`);
  },
  {
    cooldown: 3,
    locales: { nl: { description: "Begroet iemand" } },
  }
);

await Start({ token: process.env.DISCORD_TOKEN! });
```

Also: `collect()` for button/menu waits, `say({ en, nl }, ctx.locale)` for replies, `watch: true` for hot-reload, optional `guard({ via, of })` for error logging, and ctx helpers (`timeout` / `kick` / `pin` / `react` / `editMessage` / `deleteMessage`).

`intentsFor("memberJoin", "message")` builds a bitmask from Draeven event names. `intentBits("guilds", "guildMessages")` builds one from intent names. Privileged events still need the matching toggle in the Developer Portal.

On a terminal, type `stop` and press Enter to shut down. Ctrl+C and `SIGTERM` use that same path. Pass `console: false` when another host owns stdin. Non-interactive processes do not read stdin. This package is `@draeven/core` **0.1.9** (beta, Node.js 20+). Guild command sync uses `guildId`; omit it for global commands.

See the [Draeven README](https://github.com/tonymelonely/Draeven-framework) for presence, private replies, wait/edit, events, and layout examples.
