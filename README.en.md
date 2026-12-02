# Immunity · Long-term memory for DeepSeek Harness

**Open a new chat and pick up yesterday’s project.** Give DSH a place to keep decisions, working fixes and reusable scripts. An agent can retrieve the original entry when you need it, and you can open that same entry to correct it.

[Download the plugin](https://github.com/theBeautifulIce/dsh-Immunity-memory/releases/latest) · [Install in three steps](#install-in-three-steps) · [简体中文](README.md)

![The live memory panel showing its layer distribution, searchable records and an open entry](docs/images/memory-panel.png)

*Captured in DSH using a sample library. The chart uses the contents of your own store.* [Watch a short panel demo](docs/images/memory-panel-demo.gif)

## Try it in two conversations

| Ask DSH | What you get |
| --- | --- |
| **“Remember that the Heron project's acceptance batch is ORCHID-17 for the next 30 days.”** | In a new chat in the same project, ask for the acceptance batch. The agent can retrieve the value and its memory ID. |
| **“What fixed yesterday's error?”** | A pitfall note can hold the symptom, root cause, fix and checks together. Keep a short conclusion handy and open the full details on demand. |
| **“Run the same check we used last time.”** | A skill holds the procedure and its required inputs. A linked asset holds the script. The agent can retrieve the entire reviewed revision in pages, then run it with an execution tool allowed by the host. |

## One library for you and your agent

- **Follow an answer back to its source.** Paste a memory ID or search for a phrase in the sidebar panel. Edit the original, set an expiry, and inspect the before-and-after diff.
- **Keep project work together.** A project page links goals and progress. Seven notebooks cover projects, skills, assets, pitfalls, people, events and references. Optional scoped recall asks for a choice when multiple projects match.
- **Reuse the actual script.** Embed UTF-8 source in an asset or register a repository-relative file and its fingerprint. A skill references stable asset keys. Changes to the source or reviewed revision surface when the agent reads it. [Skill and asset examples](docs/reference/memory-0.5.0-rc.8-review.md#技能与脚本)
- **Inspect what reached a conversation.** Expand “Prompt estimate and recent session” for the library-wide estimate and delivery status for a selected session. Notebook details load on demand. Scoped recall and per-turn tool discovery can be enabled independently.
- **Own your data.** Store the library on your machine. Preview individual differences before merging or replacing an import, choose whether to include settings, and verify a recovery point on a supported backend.

## Install in three steps

1. Download the plugin ZIP attached to the [latest release](https://github.com/theBeautifulIce/dsh-Immunity-memory/releases/latest) and extract it. The Windows x64 archive includes the native search and compute programs.
2. In a DSH installation with plugin management, ask the agent to run the command below. Replace the example path with the extracted **directory containing `package.json`**.

   ```text
   plugin_manager action=install_bundle target="D:/Downloads/dsh-memory-plugin"
   ```

3. Reload the plugin or restart DSH, then open **Memory** in the sidebar. Try the acceptance-batch example in two chats. Under **Settings → Panel appearance**, select host-matched, light, dark or classic. Motion follows your system's reduced-motion preference.

## Inside the plugin

| Component | Role |
| --- | --- |
| **DSH plugin and panel · JavaScript** | Connect chat tools and the visual editor to one engine for eight memory layers, seven notebooks, evidence review, project scope and prompt assembly. |
| **Local retrieval and storage · Go / SQLite** | Store entries, change history and relationships. Combine full-text search, text similarity and links between records. |
| **Compute and fallback · Rust / Node.js** | Rust accelerates similarity calculations. JavaScript and Node SQLite provide fallbacks; JSON storage is available when SQLite is unavailable. The maintenance panel shows the active backend. |

For a source install, point `target` at `packages/memory-plugin`. Build native components for other platforms with `node scripts/build-go.mjs` and `node scripts/build-native.mjs`. Run project checks with `node scripts/check.mjs`.

[Developer guide](docs/开发说明.md) · [Changelog](CHANGELOG.md) · [Interface design guide](https://github.com/hhikr/endfield-ui-skill) · [License](LICENSE)
