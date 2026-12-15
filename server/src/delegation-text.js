// Pure text helpers for delegation matching: hashing and prompt unwrapping.
import {createHash} from 'node:crypto';
export const hash = s => createHash('sha256').update(s).digest('hex');
export const textOf = content => typeof content === 'string' ? content : (content || []).filter(x => ['text','input_text','output_text'].includes(x.type)).map(x=>x.text || '').join('');
// Claude TUI persists bracketed paste as one exact wrapper. Strip only a full,
// matching wrapper (hex id: Claude labels pastes like 7f31 or 1384), never arbitrary quoted/tool markup or a substring.
export function inputText(text, cli) {
  const value=text.trim();
  if(cli==='claude'){
    const paste=/^<pasted_content id="([0-9a-f]{1,12})">\n([\s\S]*)\n<\/pasted_content id="\1">$/.exec(value);
    return paste ? paste[2].trim() : value;
  }
  // Cursor persists the typed prompt inside <timestamp> and <user_query>.
  // Strip only a full wrapper (and a leading attached-skills block), like the transcript reader.
  if(cli==='cursor'){
    // A /name token in the typed text makes cursor-agent inline the skill ahead of the wrapper.
    return value.replace(/^\s*<manually_attached_skills>[\s\S]*?<\/manually_attached_skills>\s*(?=<timestamp>)/,'')
      .replace(/^\s*<timestamp>[\s\S]*?<\/timestamp>\s*/,'')
      .replace(/^\s*<user_query>\n?([\s\S]*?)\n?<\/user_query>\s*$/,'$1').trim();
  }
  // Vibe persists the typed prompt verbatim in its journal: nothing to strip.
  return value;
}
