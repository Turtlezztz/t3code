# Computer use (alpha)

Agents can look at your Mac's screen, point at things on it, and, in full-access threads, click and type in any app. Use it for apps an agent cannot reach through files, the terminal, or the [built-in browser](./browser.md).

## Turn it on

Computer use works when T3 Code's server runs on a Mac. Turn on **Settings → Labs → Computer use** for that Mac (from desktop, web, or mobile). Agent sessions that start afterwards get the tools, so start a new thread or restart the agent.

The first time an agent looks at the screen, macOS asks you to allow T3 Code under **System Settings → Privacy & Security → Screen & System Audio Recording**. The first click or keystroke asks for **Accessibility**. After allowing Screen Recording, quit and reopen T3 Code.

## What agents can do

- **See**: a screenshot of a display or of one app's front window.
- **Point**: an orange pointer with a short label appears on your screen for a few seconds, gliding from where it last pointed. It never clicks, so agents in any [permission mode](./permission-modes.md) can use it to show you where to look. To walk you through several steps, an agent can keep pointing until you click, then point at the next step.
- **Act**: click, double-click, right-click, drag, type text, and press keys or shortcuts. Only threads in **Full access** can act, because clicking and typing can reach every app on your Mac, the terminal included.

You see every action as it happens: the orange pointer glides to each click and drag, a ring marks each click, and the pointer stays for a few seconds afterwards. Clicks go straight to the app under the orange pointer, so your own cursor stays where you left it. Clicks on the menu bar or the Dock still borrow your cursor for a moment and put it back.
