"use client";

import { useState } from "react";
import { X } from "lucide-react";

export type Vocabulary = { name: string; count: number }[];

/**
 * Tags as chips. Typing suggests tags already in use, so an editor reuses "Single Malt"
 * instead of creating "Single malts"; a tag nobody has used yet is marked New before it is added.
 * Enter or a comma adds what is typed; Backspace in the empty box removes the last tag.
 */
export function TagField({ id, value, onChange, vocabulary, placeholder }: { id: string; value: string[]; onChange: (tags: string[]) => void; vocabulary: Vocabulary; placeholder?: string }) {
  const [text, setText] = useState("");
  const typed = text.trim().replace(/\s+/g, " ");
  const has = (name: string) => value.some(tag => tag.toLowerCase() === name.toLowerCase());
  const known = (name: string) => vocabulary.find(entry => entry.name.toLowerCase() === name.toLowerCase());
  const suggestions = typed.length < 2 ? [] : vocabulary
    .filter(entry => entry.name.toLowerCase().includes(typed.toLowerCase()) && !has(entry.name))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(typed.toLowerCase())) - Number(a.name.toLowerCase().startsWith(typed.toLowerCase())) || b.count - a.count)
    .slice(0, 8);
  function add(raw: string) {
    const names = raw.split(",").map(name => name.trim().replace(/\s+/g, " ")).filter(Boolean);
    const next = [...value];
    // An existing tag keeps its established spelling, whatever case the editor typed.
    for (const name of names) { const tag = known(name)?.name ?? name; if (!next.some(item => item.toLowerCase() === tag.toLowerCase())) next.push(tag); }
    if (next.length !== value.length) onChange(next);
    setText("");
  }
  return <div className="ed-tagfield">
    {value.length > 0 && <div className="ed-tagfield-chips">
      {value.map(tag => <span key={tag} className="ed-tagfield-chip">{tag}<button type="button" aria-label={`Remove ${tag}`} onClick={() => onChange(value.filter(item => item !== tag))}><X size={12} aria-hidden /></button></span>)}
    </div>}
    <input id={id} className="ed-input" value={text} placeholder={placeholder} autoComplete="off"
      onChange={event => { if (event.target.value.includes(",")) add(event.target.value); else setText(event.target.value); }}
      onKeyDown={event => {
        if (event.key === "Enter") { event.preventDefault(); if (typed) add(typed); }
        else if (event.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
      }}
      onBlur={() => { if (typed && known(typed)) add(typed); }} />
    {typed.length >= 2 && <div className="ed-tagfield-suggest" role="listbox" aria-label="Matching tags">
      {suggestions.map(entry => <button key={entry.name} type="button" role="option" aria-selected={false} onMouseDown={event => event.preventDefault()} onClick={() => add(entry.name)}>{entry.name}<small>{entry.count}</small></button>)}
      {!known(typed) && !has(typed) && <button type="button" role="option" aria-selected={false} data-new="true" onMouseDown={event => event.preventDefault()} onClick={() => add(typed)}>New tag: {typed}</button>}
      {has(typed) && <span className="ed-tagfield-note">Already on this story.</span>}
    </div>}
  </div>;
}
