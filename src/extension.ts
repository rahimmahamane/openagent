import * as vscode from 'vscode';
import axios from 'axios';
import * as cheerio from 'cheerio';

type ChatMessage = { role: 'user' | 'assistant' | 'system'; content: string };
type OpenAgentConfig = {
    model: string;
    ollamaUrl: string;
    searchKeywords: string[];
    enableWebSearch: boolean;
    webSearchTimeoutMs: number;
    ollamaTimeoutMs: number;
    maxHistory: number;
    ollamaMaxRetries: number;
    webSearchMaxRetries: number;
    retryBaseDelayMs: number;
};

export function activate(context: vscode.ExtensionContext) {
    const storedHistory = context.globalState.get<ChatMessage[]>('openagent.chatHistory', []);
    const storedTodos = context.globalState.get<string[]>('openagent.todos', []);

    let chatHistory: ChatMessage[] = Array.isArray(storedHistory) ? storedHistory : [];
    let todoList: string[] = Array.isArray(storedTodos) ? storedTodos : [];

    const provider = new OpenAgentViewProvider(context, context.extensionUri, chatHistory, todoList);

    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider("openagent-chat-view", provider)
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('openagent.clearMemory', () => {
            chatHistory.length = 0;
            provider.persistState();
            provider.updateWebview(true);
            vscode.window.showInformationMessage('Mémoire effacée.');
        })
    );
}

class OpenAgentViewProvider implements vscode.WebviewViewProvider {
    private _view?: vscode.WebviewView;

    constructor(
        private readonly _context: vscode.ExtensionContext,
        private readonly _extensionUri: vscode.Uri,
        private _history: ChatMessage[],
        private _todos: string[]
    ) {}

    public resolveWebviewView(webviewView: vscode.WebviewView) {
        this._view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._extensionUri]
        };
        webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

        webviewView.webview.onDidReceiveMessage(async (data) => {
            if (data.type === 'askAgent') {
                await this.handleAgentLogic(data.value);
            } else if (data.type === 'addTodo') {
                this._todos.push(data.value);
                this.persistState();
                this.updateWebview();
            } else if (data.type === 'removeTodo') {
                const index = Number(data.value);
                if (!Number.isNaN(index) && index >= 0 && index < this._todos.length) {
                    this._todos.splice(index, 1);
                    this.persistState();
                    this.updateWebview();
                }
            } else if (data.type === 'clearTodos') {
                this._todos.length = 0;
                this.persistState();
                this.updateWebview();
            } else if (data.type === 'clearChat') {
                this.clearChat();
            } else if (data.type === 'ready') {
                this.updateWebview(true);
            }
        });
    }

    // --- LOGIQUE DE RECHERCHE WEB GRATUITE ---
    private async performWebSearch(query: string, timeoutMs: number): Promise<string> {
        try {
            // Utilisation de DuckDuckGo HTML (version légère sans JS)
            const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
            const config = this.getConfig();
            const { data } = await requestWithRetry(
                () => axios.get(searchUrl, {
                    headers: { 'User-Agent': 'Mozilla/5.0' },
                    timeout: timeoutMs
                }),
                config.webSearchMaxRetries,
                config.retryBaseDelayMs
            );
            
            const $ = cheerio.load(data);
            let results: string[] = [];
            
            $('.result__body').each((i, el) => {
                if (i < 3) { // On prend les 3 meilleurs résultats
                    const title = $(el).find('.result__title').text().trim();
                    const snippet = $(el).find('.result__snippet').text().trim();
                    results.push(`${title}: ${snippet}`);
                }
            });

            return results.length > 0 ? results.join('\n\n') : "Aucun résultat trouvé.";
        } catch (error) {
            return "Échec de la recherche web.";
        }
    }

    private async handleAgentLogic(userInput: string) {
        const trimmed = userInput.trim();
        if (!trimmed) {
            this._view?.webview.postMessage({ type: 'status', value: 'Prêt' });
            return;
        }
        this._view?.webview.postMessage({ type: 'status', value: 'Réflexion en cours...' });

        // 1. Détection automatique du besoin de recherche
        let webContext = "";
        const config = this.getConfig();
        if (config.enableWebSearch && config.searchKeywords.some(k => trimmed.toLowerCase().includes(k))) {
            this._view?.webview.postMessage({ type: 'status', value: 'Recherche sur le web...' });
            webContext = await this.performWebSearch(trimmed, config.webSearchTimeoutMs);
        }

        // 2. Préparation du Prompt Système Multi-Domaine
        const systemPrompt = `Tu es OpenAgent. Expertise :
        - Web: React, Next.js, CSS moderne.
        - Mobile: React Native (Expo, CLI), architectures iOS/Android.
        - ML: PyTorch, Scikit-learn, optimisation de modèles.
        CONSIGNE : Utilise les infos web suivantes si pertinent : ${webContext}.
        LISTE TODO ACTUELLE : ${this._todos.join(' | ')}.
        Mémoire : Tu te souviens de tout le chat précédent.`;

        this._history.push({ role: "user", content: trimmed });
        this.trimHistory(config.maxHistory);
        this.persistState();

        try {
            const res = await requestWithRetry(
                () => axios.post(config.ollamaUrl, {
                    model: config.model,
                    messages: [{ role: "system", content: systemPrompt }, ...this._history],
                    stream: false
                }, {
                    timeout: config.ollamaTimeoutMs
                }),
                config.ollamaMaxRetries,
                config.retryBaseDelayMs
            );

            const aiResponse = res.data.message.content;
            this._history.push({ role: "assistant", content: aiResponse });
            this.trimHistory(config.maxHistory);
            this.persistState();
            
            this._view?.webview.postMessage({ type: 'addResponse', value: aiResponse });
            this._view?.webview.postMessage({ type: 'status', value: 'Prêt' });
        } catch (err) {
            const hint = formatAxiosErrorHint(err);
            this._view?.webview.postMessage({
                type: 'addResponse',
                value: `Erreur: Impossible de joindre Ollama. ${hint}`
            });
            this._view?.webview.postMessage({ type: 'status', value: 'Erreur' });
        }
    }

    public updateWebview(hydrateHistory: boolean = false) {
        if (this._view) {
            this._view.webview.postMessage({ type: 'updateTodos', value: this._todos });
            if (hydrateHistory) {
                this._view.webview.postMessage({ type: 'hydrateHistory', value: this._history });
            }
        }
    }

    private _getHtmlForWebview(webview: vscode.Webview) {
        const nonce = getNonce();
        return `
        <html>
            <head>
                <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; img-src ${webview.cspSource} https:; script-src 'nonce-${nonce}';">
            </head>
            <style>
                body { font-family: var(--vscode-font-family); color: var(--vscode-editor-foreground); }
                #status { font-size: 0.8em; color: var(--vscode-descriptionForeground); margin-bottom: 5px; }
                .actions { display: flex; gap: 6px; margin-bottom: 8px; }
                .chat-box { border: 1px solid #555; padding: 10px; height: 300px; overflow-y: auto; margin-bottom: 10px; border-radius: 4px; }
                .todo-box { border: 1px solid #555; padding: 8px; margin-bottom: 10px; border-radius: 4px; }
                .todo-title { font-weight: 600; margin-bottom: 6px; }
                .todo-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 0; }
                .todo-remove { background: #a33; border: none; color: white; padding: 4px 6px; border-radius: 3px; cursor: pointer; }
                .todo-empty { color: var(--vscode-descriptionForeground); font-size: 0.9em; }
                .msg { margin-bottom: 8px; padding: 5px; border-radius: 4px; }
                .user { background: #007acc33; border-left: 3px solid #007acc; }
                .ai { background: #4caf5022; border-left: 3px solid #4caf50; }
                input { width: 100%; padding: 8px; margin-bottom: 5px; background: var(--vscode-input-background); color: white; border: 1px solid #555; }
                button { width: 100%; cursor: pointer; padding: 8px; background: #007acc; color: white; border: none; margin-bottom: 5px; }
                button.secondary { background: #444; }
                .actions button { width: auto; flex: 1; margin-bottom: 0; }
                .todo-remove { width: auto; margin-bottom: 0; }
            </style>
            <body>
                <div id="status">Prêt</div>
                <div class="actions">
                    <button onclick="clearChat()" class="secondary">Vider le chat</button>
                    <button onclick="clearTodos()" class="secondary">Vider les TODOs</button>
                </div>
                <div id="chat" class="chat-box"></div>
                <div id="todos" class="todo-box"></div>
                <input type="text" id="input" placeholder="Une idée ? Une recherche ?">
                <button onclick="send()">Envoyer à l'Agent</button>
                <button onclick="addTodo()" class="secondary">Ajouter un TODO</button>
                <script nonce="${nonce}">
                    const vscode = acquireVsCodeApi();
                    const chatEl = document.getElementById('chat');
                    const todosEl = document.getElementById('todos');
                    function send() {
                        const v = document.getElementById('input').value;
                        if (!v.trim()) return;
                        addMessage('user', 'Moi', v);
                        vscode.postMessage({ type: 'askAgent', value: v });
                        document.getElementById('input').value = '';
                    }
                    function addTodo() {
                        const v = document.getElementById('input').value;
                        if (!v.trim()) return;
                        vscode.postMessage({ type: 'addTodo', value: v });
                        document.getElementById('input').value = '';
                    }
                    function removeTodo(index) {
                        vscode.postMessage({ type: 'removeTodo', value: index });
                    }
                    function clearTodos() {
                        vscode.postMessage({ type: 'clearTodos' });
                    }
                    function clearChat() {
                        vscode.postMessage({ type: 'clearChat' });
                    }
                    function addMessage(role, label, text) {
                        const msg = document.createElement('div');
                        msg.className = 'msg ' + role;
                        const strong = document.createElement('b');
                        strong.textContent = label + ': ';
                        const span = document.createElement('span');
                        span.textContent = text;
                        msg.appendChild(strong);
                        msg.appendChild(span);
                        chatEl.appendChild(msg);
                        chatEl.scrollTop = chatEl.scrollHeight;
                    }
                    function renderTodos(todos) {
                        todosEl.innerHTML = '';
                        const title = document.createElement('div');
                        title.className = 'todo-title';
                        title.textContent = 'TODOs';
                        todosEl.appendChild(title);
                        if (!todos || todos.length === 0) {
                            const empty = document.createElement('div');
                            empty.className = 'todo-empty';
                            empty.textContent = 'Aucun TODO pour le moment.';
                            todosEl.appendChild(empty);
                            return;
                        }
                        for (let i = 0; i < todos.length; i++) {
                            const row = document.createElement('div');
                            row.className = 'todo-row';
                            const text = document.createElement('span');
                            text.textContent = todos[i];
                            const btn = document.createElement('button');
                            btn.className = 'todo-remove';
                            btn.textContent = 'Supprimer';
                            btn.addEventListener('click', () => removeTodo(i));
                            row.appendChild(text);
                            row.appendChild(btn);
                            todosEl.appendChild(row);
                        }
                    }
                    window.addEventListener('message', e => {
                        const m = e.data;
                        if(m.type === 'addResponse') {
                            addMessage('ai', 'Agent', m.value);
                        } else if(m.type === 'status') {
                            document.getElementById('status').innerText = m.value;
                        } else if (m.type === 'hydrateHistory') {
                            chatEl.innerHTML = '';
                            for (const item of m.value) {
                                const label = item.role === 'user' ? 'Moi' : 'Agent';
                                addMessage(item.role === 'user' ? 'user' : 'ai', label, item.content);
                            }
                        } else if (m.type === 'updateTodos') {
                            renderTodos(m.value || []);
                        }
                    });
                    vscode.postMessage({ type: 'ready' });
                </script>
            </body>
        </html>`;
    }

    public persistState() {
        const config = this.getConfig();
        this.trimHistory(config.maxHistory);
        void this._context.globalState.update('openagent.chatHistory', this._history);
        void this._context.globalState.update('openagent.todos', this._todos);
    }

    public clearChat() {
        this._history.length = 0;
        this.persistState();
        this.updateWebview(true);
        this._view?.webview.postMessage({ type: 'status', value: 'Prêt' });
    }

    private trimHistory(maxHistory: number) {
        if (this._history.length > maxHistory) {
            this._history.splice(0, this._history.length - maxHistory);
        }
    }

    private getConfig(): OpenAgentConfig {
        const config = vscode.workspace.getConfiguration('openagent');
        return {
            model: config.get<string>('model', 'qwen2.5-coder:7b'),
            ollamaUrl: config.get<string>('ollamaUrl', 'http://localhost:11434/api/chat'),
            searchKeywords: config.get<string[]>('searchKeywords', ['cherche', 'trouve', 'actualité', 'doc', 'version', 'poids', 'web']),
            enableWebSearch: config.get<boolean>('enableWebSearch', true),
            webSearchTimeoutMs: config.get<number>('webSearchTimeoutMs', 6000),
            ollamaTimeoutMs: config.get<number>('ollamaTimeoutMs', 30000),
            maxHistory: config.get<number>('maxHistory', 50),
            ollamaMaxRetries: config.get<number>('ollamaMaxRetries', 1),
            webSearchMaxRetries: config.get<number>('webSearchMaxRetries', 1),
            retryBaseDelayMs: config.get<number>('retryBaseDelayMs', 500)
        };
    }
}

function getNonce() {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}

function formatAxiosErrorHint(err: unknown): string {
    if (axios.isAxiosError(err)) {
        if (err.code === 'ECONNABORTED') {
            return "Temps d'attente dépassé. Vérifie la latence du modèle.";
        }
        if (err.response?.status) {
            return `Erreur HTTP ${err.response.status}.`;
        }
        return "Vérifie qu'il tourne sur l'URL configurée.";
    }
    return "Erreur inattendue.";
}

function isRetryableAxiosError(err: unknown): boolean {
    if (!axios.isAxiosError(err)) return false;
    if (err.code === 'ECONNABORTED') return true;
    if (!err.response) return true;
    return err.response.status >= 500;
}

async function requestWithRetry<T>(
    fn: () => Promise<T>,
    maxRetries: number,
    baseDelayMs: number
): Promise<T> {
    let attempt = 0;
    let lastError: unknown;
    while (attempt <= maxRetries) {
        try {
            return await fn();
        } catch (err) {
            lastError = err;
            if (!isRetryableAxiosError(err) || attempt === maxRetries) {
                break;
            }
            const delay = baseDelayMs * Math.pow(2, attempt);
            await sleep(delay);
            attempt++;
        }
    }
    throw lastError;
}

function sleep(ms: number) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
