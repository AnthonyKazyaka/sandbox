// Works out what to type on the PC from what happens in the phone's text field.
// No DOM here, so it can be tested in Node.

// Blank lines before the text. Without them, Backspace in an empty field would change nothing and go
// unnoticed; they also mark a word boundary, so the phone's suggestions work normally.
const PADDING = 100;

const segmenter = globalThis.Intl?.Segmenter && new Intl.Segmenter();
/** Split into what a person sees as characters, because one Backspace deletes a whole emoji. */
const characters = (text) => (segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text));

export class TypedText {
    constructor() {
        this.reset();
    }

    /** Forget what was typed; returns the value the field must now have. */
    reset() {
        this.padding = PADDING;
        this.current = '\n'.repeat(PADDING);
        return this.current;
    }

    /** True when the field needs its padding back. */
    get needsReset() {
        return this.padding === 0;
    }

    /**
     * Take the field's new value. The PC's cursor is always at the end of the text, so a change
     * further back is made by deleting back to it and typing the rest again.
     */
    update(value) {
        const before = characters(this.current);
        const after = characters(value);
        let same = 0;
        while (same < before.length && same < after.length && before[same] === after[same]) same++;

        const text = after.slice(same).join('');
        const paddingLost = same < this.padding;
        let backspaces = before.length - Math.max(same, this.padding);
        // Deleting past the start is one Backspace, even if the keyboard took a whole run of padding.
        if (paddingLost && !text) backspaces++;

        this.padding = Math.min(this.padding, same);
        this.current = value;
        return { backspaces, text };
    }
}
