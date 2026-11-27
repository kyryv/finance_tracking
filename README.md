# Finance Tracker

A minimal personal finance tracker: one list of entries, each marked **Surviving** (essentials), **Living** (lifestyle) or **Income**, with monthly charts and savings balances in several currencies.

This first version runs locally: `Finance Tracker.vbs` starts a small Node.js server (`server.js`, Node 22.13+, no packages) that stores everything in `data/finance.db` (SQLite). The `data/` folder is never committed.
