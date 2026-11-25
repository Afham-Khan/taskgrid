# TaskGrid — working rules

Read `docs/ARCHITECTURE.md` first. It is the contract (engine interface, messages, events, data model, endpoints, snapshot shape, screens, tokens).

- Python 3.12 venv at `api/.venv`. Run Python through `node scripts/py.mjs ...` from the repo root, or `api/.venv/Scripts/python.exe` directly.
- PostgreSQL runs on 127.0.0.1:5438 (`npm run db` at repo root). API on 8020, web on 5190. Never use ports 3000, 3001, 4000, 5180, 8010, 5432, 5434, 5436.
- Never delete data. Never drop the `taskgrid` database. Tests only touch `taskgrid_test`.
- Do not commit; the lead commits. Do not edit files owned by another workstream unless your brief says so.
- Follow existing patterns before adding new ones. Reuse shared modules/components. No unnecessary comments or files.
- Engine code must stay readable for students defending it at a viva: clear names, small functions, a short docstring per module saying which PDC concept it implements.
- Backend: pytest for every engine behaviour and every endpoint (happy path, validation, 404/409). Run `npm test` before reporting done.
- Frontend: TypeScript strict. Tokens only from `web/src/styles/globals.css` via Tailwind role names; no raw hex in components. Check 375px, 768px and desktop widths. `npm run build` and `npm run lint` must pass.
