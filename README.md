# OpenAgent Pro

Extension VS Code d'assistance IA multi-domaine (Web, Mobile, ML) avec mémoire de chat, TODOs et recherche web optionnelle. Le projet est prévu pour être open source afin d'aider la communauté à démarrer rapidement avec un agent local basé sur Ollama sans payer.

## Fonctionnalités

- Chat IA dans la barre latérale VS Code
- Mémoire de conversation persistante
- TODOs visibles et gérables
- Recherche web automatique (DuckDuckGo HTML)
- Paramètres configurables (modèle, timeouts, retries, mots-clés)
- Webview sécurisée (CSP + nonce)

## Pré-requis

- VS Code `^1.80.0`
- Node.js + npm
- Ollama installé et un modèle disponible (par défaut `qwen2.5-coder:7b`)

## Installation (VSIX)

- Ouvrir VS Code
- `Ctrl/Cmd+Shift+P` → `Extensions: Install from VSIX...`
- Sélectionner `openagent-pro-1.0.0.vsix`

## Développement local

1. `npm install`
2. Compiler:
   - `npm run compile`
3. Mode watch:
   - `npm run watch`
4. Lancer l'extension:
   - Ouvrir la vue d'extension et appuyer sur `F5` (Extension Development Host)

## Configuration

Ces options sont accessibles via les paramètres VS Code (recherche `OpenAgent`):

- `openagent.model` (string, défaut: `qwen2.5-coder:7b`)
- `openagent.ollamaUrl` (string, défaut: `http://localhost:11434/api/chat`)
- `openagent.enableWebSearch` (boolean, défaut: `true`)
- `openagent.searchKeywords` (string[], défaut: `cherche`, `trouve`, `actualité`, `doc`, `version`, `poids`, `web`)
- `openagent.webSearchTimeoutMs` (number, défaut: `6000`)
- `openagent.ollamaTimeoutMs` (number, défaut: `30000`)
- `openagent.maxHistory` (number, défaut: `50`)
- `openagent.ollamaMaxRetries` (number, défaut: `1`)
- `openagent.webSearchMaxRetries` (number, défaut: `1`)
- `openagent.retryBaseDelayMs` (number, défaut: `500`)

## Commandes

- `OpenAgent: Effacer la mémoire de l'Agent` (`openagent.clearMemory`)

## Notes

- Si la recherche web échoue, l'agent continue sans contexte web.
- Si Ollama est indisponible, un message d'erreur clair s'affiche dans la vue.

## Contribuer

Les contributions sont bienvenues. Ouvrez une issue pour discuter d'une amélioration ou proposez un pull request.

## Licence

MIT. Voir `LICENSE`.
# openagent
