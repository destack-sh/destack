---
title: "Introducing Destack"
subtitle: "The software factory needs a software engine."
date: "2026-11-25"
author: "Florian"
---

> [!ABSTRACT]
> Destack is an **open-source software engine** for general purpose application software, just like Unity and Unreal are engines for games.
> Think **GitHub + NPM + Convex + Vercel + Sentry in one**, with all the boring decisions already made: auth, migrations, multiplayer, permissions, workflows, telemetry, testing.
>
> Basically, Destack is everything you need for **your personal, portable Claude Artifacts** style suite of horizontal and vertical software, premade and custom.
> To unify software, Destack **standardises software production and deployment**:
>
> 1. **Build first-class custom software**, with your AI in a standardised pipeline.
> 2. **Integrate every app and agent**: one account, one database, no walls.
> 3. **Control your whole stack**: your data, your context, your machine.
>
> The Destack comprises both the platform core for building malleable software _and_ standard apps for common use cases (think Notion, Linear, Miro).
> Everything built on Destack is standardised and integrated by construction, and thus accessible and programmable by agents.
>
> [Skip to The Destack](#the-destack)

Software is entering its Cambrian Explosion era, and - it is worth remembering - that means most species will go extinct, and the survivors will look rather different.
Both products and processes will undergo intense evolutionary pressure, with fast migrations enabling the full exploration of the space of all possible software until a new optimum emerges.

![Illustration of a Cambrian ecosystem, with Kylinxia, trilobites, worms, and colourful sponges beneath deep blue water.](./cambrian-sea.jpg){width=600}
[Cambrian marine life](https://www.eurekalert.org/multimedia/686747) — Huang Diying, Chinese Academy of Sciences.

The contemporary stack is structurally broken.
The "stack" is a thousand little silos, each with their own slightly incompatible slice of software, each demanding its own terms and standards.
The "stack" was never designed as one whole, and nothing _quite_ fits together.

The technical debt accumulated over decades of organic software growth is now due.
Probabilistic computing is here, and we _could_ infuse intelligence into all software, but we're stuck on an opaque stack that rejects integration at every layer - so, we got APIs and MCPs.

> To put it quite bluntly: as long as there were no machines, programming was no problem at all; when we had a few weak computers, programming became a mild problem, and now we have gigantic computers, programming has become an equally gigantic problem.
>
> — Edsger Dijkstra, _The Humble Programmer_ (1972)

The familiar features that make modern software modern - cloud-based, multiplayer, multi-vendor, multi-stack - also make it hostile to agents.
Fragmenting context and control across the mosaic that is the old stack precludes personalised, malleable, intelligent software.

Half a century after the last software crisis, the computing stack is once again buckling under the weight of a more powerful machine.
Once more, we get to reconsider what programming even means and reshape software for the 21st-century.

# Higher Order Programming

The history of programming is one of monotonically increasing levels of abstraction in specifying mechanically repeatable behaviour: from handcrafting mechanical gears, to wiring up vacuum tubes, to punching paper cards, to coding assembly, to writing C, to programming Java, to scripting Python, to asking an LLM.

Climbing the ladder of abstraction yields more output for every (human) bit of input.
We gradually remove ourselves from the cumbersome burden of having to spell out _exactly_ what we want the machine to be doing: which gears? which wires? which bits? which registers? what memory? what computer? _where_ computer? _when_ computer?

![The 1832 demonstration portion of Babbage’s Difference Engine No. 1, with its columns of brass gears and hand crank.](./babbage-engine.jpg){width=440}
[Difference Engine No. 1, 1832](https://commons.wikimedia.org/wiki/File:Babbages_difference_engine_1832.jpg) — Sebastian Wallroth, public domain.

Programming, then, is just reified problem solving: iterating, thinking, working to understand the shape of a problem and specifying its solution in some mechanically repeatable form.
We used to solve software-shaped problems with artisanal next-character-prediction of symbolic code, but, really, programming doesn't have to be any formal language at all.

Indeed, there was programming before code, and so there is programming after code - and programming _alongside_ code already has rich prior art.
Game developers have iterated on multimodal software production over decades:
early game development was a schlep!
Only a tiny guild of brilliant nerds managed to produce presentable commercial games.

To build a game, _everyone_ had to write their own graphics, networking, scripting, asset pipelines, editors - a whole engine for every game, on top of the actual game!
Then, we figured out how to package the hard bits into reusable components, and those into complete, higher-level packages we call "game engines".

![IBM’s 1951 advertisement, 150 Extra Engineers, showing rows of engineers doing calculations.](./ibm-extra-engineers.jpg){width=480}
[150 Extra Engineers, 1951](https://commons.wikimedia.org/wiki/File:IBM_150_Extra_Engineers_1951.jpg) — IBM.

Modern game engines go _far_ beyond traditional software frameworks like Django or Rails or some flavorless blend of cloud services.
The best game engines are integrated software platforms: a runtime, an editor, tools, packaging, netcode, a deployment platform, and myriad affordances for prototyping, iterating, refining, and shipping games.

Like most new abstractions, game engines _initially_ didn't provide quite the same level of control as their underlying substrate.
Over time, however, building with a game engine became so much more productive that it enabled a new scale of project, and empowered a new type of contributor - designers, writers, and artists could now contribute _directly_.

Game engines never "superseded" code, even as a lot of code was abstracted away for use cases that previously required it.
Code is still there, it's still relevant, but - thanks to game engines - we can build and ship commercial games without thinking in code.

# The Software Engine

General purpose software is now hitting similar issues that games have long solved.
The principal components have ossified, but they're scattered and reconstituted a thousand different ways.
Now, _all_ software needs a proper "software engine": an _integrated_ "platform software" with building blocks to support a new level of "userland software".

The objective of "software factories" is elevating developers in the production process, but by itself, such higher level programming lacks higher order specification.
Steering open ended software only through the peephole of a chatbox, we lose track of where to go next, and how to get there, in frighteningly short order.
Why?

It is insufficient to accelerate the software production _process_, because the software _is_ the specification, and a higher order process requires a higher order specification.
The software _factory_ thus requires a software _engine_: to truly industrialise the manufacture of software with _new_ integrated processes that standardise the software substrate itself.

![A full-size Wright Flyer replica mounted on a test stand inside the Ames wind tunnel, with two engineers standing beside it.](./wright-flyer-wind-tunnel.jpg){width=640}
[Wright Flyer replica in the Ames wind tunnel](https://www.nasa.gov/image-article/wright-flyer/) — NASA, public domain.

Despite half a century of development, our tools for building and understanding software systems are surprisingly primitive.
We _still_ struggle with "works on my machine", and reproducing observed issues in the "laboratory" is virtually impossible.
Software will run _everything_, faster than anyone can verify.
How do we make sure it's the right software?

Fundamentally, there is not a single test, certificate, proof, or magic gate that you can run to convince me that some non-trivial general software program is correct.
The correctness of any complex software system spans many granularities, and mathematical "proof", green tests, smoke tests, and passing gates all mean nothing if it's not what I actually _meant_.

The only way to ensure "correctness" for general purpose software - that is: does it do what it should? - is to look, to see the software in motion, from many different angles and granularities, to see the model in action with feedback from reality.

Notably, establishing model correctness in the general sense is not an intelligence problem at all - it's a human problem, and a reality problem.
The world gets a vote too, just as I don't know what I want until I see it, and I don't know what I don't want until I see that, too.

![Reshaping walls, gates and buildings in Tiny Glade.](./tiny-glade.mp4){width=600 poster=./tiny-glade.webp}
[Building in Tiny Glade](https://store.steampowered.com/app/2198150/Tiny_Glade/) — Pounce Light, release date trailer excerpt.

Thus, the continuous process of _shaping_ is critical not just for "malleable" software but - because programming is just reified problem solving - for all software.
Software production from databases to web apps to spreadsheets spans one continuum that has been separated into rigid planes only by historical happenstance, and now must be standardised and unified.

Until now, the cardinal sin of malleable software has been that "userland malleability" as in spreadsheets is too limited, while general software is annoying to build and maintain.
Now, the equation has flipped: building is cheap, and the lack of integration is expensive.
How do you join "reminders in Notion" with "leads in Salesforce" and "events in Outlook"?

We have all these amazing new probabilistic computing capabilities to infuse into our software, but due to the lack of integration all we get are MCPs and sidebars with chatboxes.
Forms don't _autocomplete_ intelligently, software is not adaptive, apps are not magic.
Where is all the automation?
Where is the higher order software?

# The Destack

Each new level of abstraction in programming requires new, higher order processes _with_ new, higher order specifications.
One cannot succeed without the other, because the fragmented software production and deployment process need to be unified.
A _software engine_ for the _software factory_.

That is Destack: an open-source _software engine_ for general purpose apps.
As a coarse analogy, Destack is like GitHub + NPM + Convex + Vercel + Sentry in one: an integrated system for software production with standardised principal building blocks for modern software: auth, migrations, services, multiplayer, workflows, telemetry, testing, and hosting.

Standardising software on a single, expressive software engine enables much greater freedom of movement by reducing variance in the produced software.
Once every app speaks the same API, feels and looks the same, and works with the same building blocks, reviews are much simpler, integration pain disappears, and exploration is seamless.

![Eleven versions of Picasso's bull, progressing from a detailed animal to a few essential lines.](./picasso-bull.jpg)
[The Bull, 1945–46](https://drawpaintacademy.com/the-bull/) — Pablo Picasso, reproduction via Draw Paint Academy.

Destack integrates software along the matrix of durability and customisation:

1. **"Category 1"**: Durable, pre-made, maybe lightly customised (e.g., docs and tasks like Notion and Linear)
2. **"Category 2"**: Durable, custom made (e.g., an internal tool, a dashboard)
3. **"Category 3"**: Ephemeral, pre-made (e.g., a poll, a booking page, a sign-up sheet)
4. **"Category 4"**: Ephemeral, custom made (e.g., a one-off visualisation, an artifact your agent makes)

<!--Following the game engine model, Destack integrates libraries and tools for interactively building, understanding, and refining software products, all based on modern best practices.
It's as indestructible as can be, and you can host it entirely yourself, we can tunnel for you, or you could let us take care of everything.
(Or any combination.)-->

And of course, beyond just the software platform and engine,
_and_ a ready-to-wear suite of common applications built on top.

<!--Destack is fully open source and you can try it yourself or with your agent in a few minutes:-->

[Try it](/docs/setup).
Destack is fully open source and moving in is one prompt.
