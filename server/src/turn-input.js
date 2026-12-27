// Tells, from the raw input of a pane's terminal, when the operator submitted a prompt: the spawn
// guard's turn time for a Vibe pane, whose journal has no prompt times. Only a likely prompt counts:
// an Enter that ends a line holding text, outside a bracketed paste, that is not a slash command,
// while the pane does not wait for an answer to a question of its own (an approval, a choice).
// Keys this does not model (arrows that move the cursor, history recall) can make it miss a prompt;
// a missed prompt only delays the "hook went silent" notice, a false one would raise it.
const PASTE_ON = '\x1b[200~';
const PASTE_OFF = '\x1b[201~';

export function createTurnInput() {
  const lines = new Map(); // session id -> { text, paste }
  return {
    /** Feeds one input frame; true when it submitted a prompt. `asking()` is read only at an Enter. */
    feed(id, data, asking = () => false) {
      if (typeof data !== 'string') return false;
      const line = lines.get(id) || { text: '', paste: false };
      lines.set(id, line);
      let submitted = false;
      for (let i = 0; i < data.length; i++) {
        if (data.startsWith(PASTE_ON, i)) { line.paste = true; i += PASTE_ON.length - 1; continue; }
        if (data.startsWith(PASTE_OFF, i)) { line.paste = false; i += PASTE_OFF.length - 1; continue; }
        const c = data[i];
        if (c === '\x1b') { // another escape sequence (arrows, focus, ...): skipped
          if (data[i + 1] === '[' || data[i + 1] === 'O') { i += 2; while (i < data.length && !/[@-~]/.test(data[i])) i++; } else i++;
          continue;
        }
        if (c === '\r' && line.paste) { line.text += '\n'; continue; }
        if (c === '\r') {
          const text = line.text.trim();
          line.text = '';
          if (text && !text.startsWith('/') && !asking()) submitted = true;
          continue;
        }
        if (c === '\x7f' || c === '\b') { line.text = line.text.slice(0, -1); continue; }
        if (c === '\x15' || c === '\x03') { line.text = ''; continue; } // Ctrl+U, Ctrl+C
        if (c >= ' ' || c === '\n') line.text += c;
      }
      return submitted;
    },
    clear(id) { lines.delete(id); },
  };
}
