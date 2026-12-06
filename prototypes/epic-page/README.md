# PROTOTYPE: epic page (#16)

Throwaway. Answers the questions on [#16](https://github.com/EmilSoleymani/ashlog/issues/16): how an epic page lays out its child tree with rolled-up progress, the Tickets / Updates / Risks / Decisions / Learnings views, the fields of each epic note, and the Updates editor with a live 250-word count.

Three layouts, switch with the bottom bar, the arrow keys or `?variant=A|B|C`. All data is in memory and resets on reload.

```sh
pnpm install
pnpm dev        # http://localhost:5173/?variant=A
pnpm build      # dist/index.html, one self-contained file
```

Do not import anything from here into the real app.
