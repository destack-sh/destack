<p align="center">
  <a href="https://destack.sh">
    <picture>
      <source srcset="@platform/brand/wordmark/wordmark-dark.svg" media="(prefers-color-scheme: dark)">
      <img src="@platform/brand/wordmark/wordmark-light.svg" alt="Destack" width="320">
    </picture>
  </a>
</p>
<p align="center">Build first-class custom software, integrate every app and agent, control your whole stack.</p>
<p align="center">
  <a href="https://discord.gg/xUFQ45TWYd"><img alt="Discord" src="https://img.shields.io/badge/discord-join-5865f2?style=flat-square&logo=discord&logoColor=white" /></a>
  <a href="https://github.com/destack-sh/destack/actions/workflows/check.yml"><img alt="Check" src="https://img.shields.io/github/actions/workflow/status/destack-sh/destack/check.yml?style=flat-square&branch=main&label=check" /></a>
  <a href="LICENSE.txt"><img alt="License" src="https://img.shields.io/github/license/destack-sh/destack?style=flat-square" /></a>
</p>
<p align="center">
  <a href="https://destack.sh">Website</a> ·
  <a href="https://destack.sh/docs/">Docs</a> ·
  <a href="https://destack.sh/blog/">Blog</a>
</p>

---

Destack is an **open-source software engine** for building and deploying general purpose applications, much like what Unreal Engine is for games.
Think **GitHub + NPM + Convex + Vercel + Sentry in one**, with all the boring decisions already made: auth, migrations, services, multiplayer, workflows, telemetry, testing, and hosting.

Basically, Destack is everything you need for **your personal, portable Claude Artifacts** style suite of horizontal and vertical software, premade and custom.
To unify software, Destack **standardises software production and deployment**:
 1. **Build first-class custom software** with your AI in a standardised pipeline.
 2. **Integrate every app and agent**: one account, one database, no walls.
 3. **Control your whole stack**: your data, context and code, on any machine you choose.

_Your_ entire Destack - your own superapp, your personal context, your standardised apps, your custom tools - runs on a _single_ machine wherever you want: on your laptop, or on your server, or on our cloud.
Destack integrates software along the matrix of durability and customisation:
1. **"Category 1"**: Durable, pre-made, maybe lightly customised (e.g., docs and tasks like Notion and Linear)
2. **"Category 2"**: Durable, custom made (e.g., internal tools, a dashboard for your shop)
3. **"Category 3"**: Ephemeral, pre-made (e.g., a poll, a booking page, a sign-up sheet)
4. **"Category 4"**: Ephemeral, custom made (e.g., a one-off visualisation, an artifact your agent makes)

The Destack comprises both the platform core for building malleable software _and_ standard apps for common use cases (like Notion or Linear).
All apps built on Destack get the advantages of standardisation and integration out of the box and are thus fully hackable and programmable by your agents.

## Install

Moving in to your Destack is a single prompt - just ask your agent:
```md
Set up my Destack: https://destack.me
```

Alternatively, you can install Destack manually:

```bash
curl -fsSL https://destack.sh/install | sh
```

## Architecture

Destack is (almost) entirely written "in itself" using TypeScript and other modern, boring Web technologies.
The actual "stack" is carefully composed with [incremental granularity](https://caseymuratori.com/blog_0016) in mind, generally organised into six layers:

 1. **[Identity](ARCHITECTURE.md#01-identity)**: one account for every person, agent and app
 2. **[Presentation](ARCHITECTURE.md#02-presentation)**: one look and feel, on web and desktop
 3. **[Application](ARCHITECTURE.md#03-application)**: one API for basically everything
 4. **[Persistence](ARCHITECTURE.md#04-persistence)**: one data plane, synced everywhere
 5. **[Source](ARCHITECTURE.md#05-source)**: one central repository for all code and builds
 6. **[Infrastructure](ARCHITECTURE.md#06-infrastructure)**: run anywhere, from your laptop to the edge

The packages of each layer, with what they do and the prior art they follow, are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Contributing

Destack is not currently open for public *source* contributions, but we welcome feedback, issues, and ideas.

## License

Destack is fully open source under the Apache License 2.0 across the full stack (see [LICENSE.txt](LICENSE.txt)).
Destack™ is a trademark of Symbol Industries (see [TRADEMARKS.md](TRADEMARKS.md)).
