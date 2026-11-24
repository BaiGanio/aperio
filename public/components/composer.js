// @ts-check
// public/components/composer.js - <aperio-composer>: the input (spec S3.3 §2.5).
// Enter sends, Shift+Enter is a new line, Enter during IME composition does
// nothing. The button is Send, or Stop while a turn runs. Off while the socket is
// not open. It talks to the chat service, never to the socket.

/** @typedef {import('../state/store.js').Store} Store */
/** @typedef {import('../state/chat-reducer.js').Chat} Chat */
/** @typedef {{ say(text: string): boolean, stop(): boolean }} ChatApi */

export class Composer extends HTMLElement {
  constructor() {
    super();
    const preset = /** @type {{ store?: Store, chat?: ChatApi }} */ (/** @type {unknown} */ (this));
    /** @type {Store | null} */
    this.store = preset.store ?? null;
    /** @type {ChatApi | null} */
    this.chat = preset.chat ?? null;
    /** @type {Array<() => void>} */
    this.offs = [];
    /** @type {HTMLTextAreaElement | null} */
    this.input = null;
    /** @type {HTMLButtonElement | null} */
    this.button = null;
  }

  connectedCallback() {
    this.release();
    if (!this.input) this.build();
    const store = this.store;
    if (!store) return;
    const sync = () => this.sync();
    this.offs.push(store.subscribe('chat', sync), store.subscribe('connection', sync));
    this.sync();
  }

  disconnectedCallback() {
    this.release();
  }

  release() {
    for (const off of this.offs) off();
    this.offs = [];
  }

  build() {
    const input = /** @type {HTMLTextAreaElement} */ (document.createElement('textarea'));
    input.className = 'composer-input';
    input.rows = 1;
    input.placeholder = 'Message Aperio';
    input.setAttribute('aria-label', 'Message');
    const button = /** @type {HTMLButtonElement} */ (document.createElement('button'));
    button.type = 'button';
    button.className = 'composer-button';
    input.addEventListener('keydown', (e) => {
      const k = /** @type {KeyboardEvent} */ (e);
      if (k.key !== 'Enter' || k.shiftKey || k.isComposing || k.keyCode === 229) return;
      k.preventDefault();
      this.submit();
    });
    button.addEventListener('click', () => {
      if (this.busy()) this.chat?.stop();
      else this.submit();
    });
    this.input = input;
    this.button = button;
    this.append(input, button);
  }

  busy() {
    return Boolean(/** @type {Chat | undefined} */ (this.store?.get('chat'))?.busy);
  }

  submit() {
    if (!this.input || this.busy()) return;
    if (this.chat?.say(this.input.value)) this.input.value = '';
  }

  sync() {
    if (!this.input || !this.button) return;
    const open = this.store?.get('connection') === 'open';
    const busy = this.busy();
    this.input.disabled = !open;
    this.button.disabled = !open;
    this.button.textContent = busy ? 'Stop' : 'Send';
    this.button.classList.toggle('is-stop', busy);
  }
}
