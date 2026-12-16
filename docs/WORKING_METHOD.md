# Working method

How every session and agent works on this project. Set by the owner; more requirements will be
added here over time. **Read this before you start, and follow it.**

## What the owner wants at the end

A working product that can be used on a **MacBook, iPhone, Android phone and Windows laptop**.
Everything runs **locally**, and **nothing in the product costs money** (no paid cloud, no
subscriptions, no paid APIs).

## Goals

Set big, even "delusional", goals first ([GOALS.md](GOALS.md)), without judging feasibility while
brainstorming. Then work towards them. Calling a goal infeasible requires *showing* that it is
(measurements, a failed experiment, a hard limit), not assuming it. The owner's position: it is
feasible.

## The loop (the lead agent is "the boss")

1. Check what still has to be done; create/update the task list ([../native/PROGRESS.md](../native/PROGRESS.md)).
2. Check that nothing is built twice, and research whether other people's work (libraries, open
   source projects, models) can be used instead.
3. Update the plan ([NATIVE_PLAN.md](NATIVE_PLAN.md)) with what that changed.
4. Work in a loop as the boss: hand tasks to other agents so the project runs efficiently.
5. After every task: reflect on what was done (what went well, what not, what to change).
6. After every task: check for sensitive information (keys, tokens, passwords, personal data)
   before pushing (`scripts/check-secrets.sh`).
7. After every task: the boss updates the task list, starts new agents, keeps work organised.

## Code requirements

- Easy to follow, as a senior developer would write it.
- Well documented, but not a comment on every line: keep it clear and uncluttered.
- Not only the comments, the code itself is clear and well structured.
- All code (names, comments, docs inside code) is in **English**.
- No useless code: research first whether existing code or a library already solves it.
- Secure code.
- Bugs are found by tests and fixed by us; a change is not done until it is tested.

## Practical rules for agents

- Work on the branch you are given; the boss merges. Small, focused commits.
- Keep `native/PROGRESS.md` current: state, evidence (test name, measurement), next steps.
- Respect the existing ground rules in [PLAN.md](PLAN.md) §1 (no fake features, non-destructive,
  never silently drop preset settings).
- Licences: check the licence of everything you reuse and record it in [LICENSES.md](LICENSES.md).

---

## The owner's original instruction (Dutch, verbatim)

> IK wil dat je straks een groot doel stelt, en daar naartoe gaat werken. Ik wil dat je delusional
> bent in je doelen, maar eerst gaat nadenken over delusional doelen, en nog niet aan of het
> haalbaar is. Verder moet je aan gaan tonen dat die doelen niet haalbaar zijn als je zecht dat
> het niet lukt. het is namelijk wel haalbaar.
>
> wat ik zelf wil hebben aan het einde:
> een werkend product die gebruikt kan worden op een macbook, iphone, androit telefoon, windows
> laptop. Alles moet locaal draaien, en niks moet geld kosten in het product.
>
> dit is hoe je aan de slag gaat:
>
> 1, check wat er nog gedaan moet worden en ga je takenllijst maken/updaten.
> 2. ga kijken of je geen dubbele dingen maakt, en onderzoek daarbij of je andere mensen hun werk
>    kan gebruiken
> 3. update daarna nogmaals je plan
> 4. ga daarna in een loop als baas en stuur andere agents aan om dit project efficienter te laten
>    lopen.
> 5. na elke taak reflecteer je op wat je hebt gedaan.
> 6. na elke taak check je of er iets van gevoelige informatie in de code zit voordat je het pushed.
> 7. na elke taak zorg je dat jij als de baas de todolijst update, nieuwe agents aan de slag zet.
>    georganiseerd werkt.
>
> een aantal eisen voor de code
>
> * makkelijk te volgen (als een senior codeur)
> * goed gedocumenteerd, maar niet overal text regels. houd het overzichtelijk
> * zorg dat niet alleen de texten die het verduidelijken, maar ook de code zelf overzichtelijk is.
> * zorg dat all het code in het engels is geschreven.
> * zorg dat er onderzocht wordt dat er geen nutteloze code wordt gemaakt, vaak is er al bestaande
>   code die bepaalde dingen oplost.
> * zorg dat de code veilig is.
> * zorg dat als er bugs in de code zitten, dat getest wordt en dat je dat zelf oplost.
>
> zorg dat deze lijst en deze prompt goed opgeslagen wordt als de manier van werken, er komen
> uiteindelijk nog meer eisen, maar voor nu is dit goed
