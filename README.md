# sandbox

A collection of interactive games and experiments.

## Projects

### Auto-Shooter: Chaos Arena
A wave-based survival auto-shooter inspired by Vampire Survivors. The character automatically moves, aims, and fires while you make strategic upgrade choices.

**Features:**
- Hands-off gameplay - character moves and shoots automatically
- Wave-based enemy spawning with increasing difficulty
- Strategic upgrade system with multiple paths
- 4 enemy types including bosses every 5 waves
- Explosive visual effects and particle systems
- Screen shake and chaos that scales with upgrades

**Location:** `/auto-shooter/`
[Live version](https://anthonykazyaka.github.io/sandbox/auto-shooter)

### Game of Life - Ancestry & Age Visualization
Conway's Game of Life with visual enhancements showing cell ancestry through colors and age through brightness.

**Location:** `/game-of-life-ancestry/`
[Live version](https://anthonykazyaka.github.io/sandbox/game-of-life-ancestry)

### Family To-Do Tracker
A beautiful, customizable, and secure family task management app with analytics, gamification, and PWA support. Organize tasks, track progress, and collaborate with your family—all in your browser.

**Features:**

- Visual task management with priorities, categories, and streaks
- Analytics dashboard with charts and insights
- Multiple color themes and schemes
- Local-first, privacy-focused, offline-ready
- PWA: installable on desktop and mobile

**Location:** `/to-do-tracker/`
[Live version](https://anthonykazyaka.github.io/sandbox/to-do-tracker)

### GPS Admin - Genie's Pet Sitting Administration
A smart scheduling and workload management system for pet sitting businesses. Integrates with Google Calendar to provide workload analytics, event categorization, and professional reporting.

**Features:**

- Google Calendar integration with OAuth 2.0
- Work event detection and categorization (drop-ins, overnights, meet & greets)
- Automated event list export (text and CSV formats)
- Overnight stay tracking with multi-night calculation
- Flexible grouping options (by client, date, or service type)
- Intelligent personal event filtering
- GitHub Actions deployment with secure credential injection

**Location:** `/gps-admin/`
[Live version](https://anthonykazyaka.github.io/sandbox/gps-admin)

**Setup:** See [DEPLOYMENT.md](./DEPLOYMENT.md) for Google Calendar API configuration

### Game Backlog Tracker
A modern, intelligent web application for managing and prioritizing your video game backlog, with AI assistant integration via Model Context Protocol (MCP).

**Features:**

- Smart prioritization algorithm ranks games based on interest, length, and backlog age
- RAWG API integration for automatic game data, cover art, and Metacritic scores
- Status tracking: Backlog, Currently Playing, Completed, Wishlist
- Statistics dashboard with platform and genre visualizations
- Dark/light themes with responsive design
- Local-first data storage with import/export
- MCP server for AI assistant integration (Claude Desktop, VS Code)
- 9 AI tools for natural language game management

**Location:** `/game-backlog-tracker/`
[Live version](https://anthonykazyaka.github.io/sandbox/game-backlog-tracker)

**Note:** RAWG API key required - get one free at [rawg.io/apidocs](https://rawg.io/apidocs)

### Pixel Sandbox
A 3D voxel sandbox with falling-sand physics (stone, sand, water, lava, oil, fire). It plays in any WebGL browser with a mouse and keyboard; VR (WebXR) is optional.

**Desktop controls:** click to capture the mouse (ESC releases it). W A S D fly, Space/E up, Q/C down, Shift sprint, 1–6 choose material, Tab switches tool (pour / spout / erase), left-click uses the tool, right-click erases, scroll sets mid-air reach or spout rate. An outline shows the cell the tool will act on.

**Location:** `/pixel-sandbox/`
[Live version](https://anthonykazyaka.github.io/sandbox/pixel-sandbox/index.html)

### Phone Trackpad
Use a phone as a trackpad and keyboard for a Windows PC: drag to move, tap to click, two fingers to scroll, and type with the phone's own keyboard. A small Node server on the PC serves the page; the phone only needs a browser.

**Location:** `/phone-trackpad/` (runs on your own PC, so there is no live version). See its [README](./phone-trackpad/README.md).

## Testing

Each project's behaviour is covered by deterministic unit tests (Node's built-in
test runner) and browser tests (Playwright/Chromium). The apps themselves stay
dependency-free; the test tools are dev dependencies only.

```bash
npm ci
npm test
```

See [VERIFICATION.md](./VERIFICATION.md) for what is checked and the before/after evidence.

