// Works out what to type on the PC from what happens in the phone's text field.
// No DOM here, so it can be tested in Node.

// Blank lines before the text. Without them, Backspace in an empty field would change nothing and go
// unnoticed; they also mark a word boundary, so the phone's suggestions work normally.
const PADDING = 100;

const segmenter = globalThis.Intl?.Segmenter && new Intl.Segmenter();
/** Split into what a person sees as characters, because one Backspace deletes a whole emoji. */
const characters = (text) => (segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text));

/**
 * Whether one press of an arrow key surely passes this character, in the expected direction: not
 * emoji and accents made of several parts, nor right-to-left scripts.
 */
const isSimple = (character) => character.length === 1 && !/[\n\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(character);

export class TypedText {
    constructor() {
        this.reset();
    }

    /** Forget what was typed; returns the value the field must now have. */
    reset() {
        this.padding = PADDING;
        this.afterCursor = 0; // How many characters are to the right of the PC's cursor. All simple.
        this.current = '\n'.repeat(PADDING);
        return this.current;
    }

    /** True when the field needs its padding back. */
    get needsReset() {
        return this.padding === 0;
    }

    /**
     * Take the field's new value, with its cursor at `caret`. Returns what to do on the PC: move the
     * cursor this far (negative is left), press Backspace this often, and type the text.
     *
     * What follows the phone's cursor is left alone, by moving there first. Only what an arrow key
     * may not pass reliably is deleted and typed again.
     */
    update(value, caret = value.length) {
        if (value === this.current) return { move: 0, backspaces: 0, text: '' };
        const before = characters(this.current);
        const after = characters(value);

        const maxKept = Math.min(characters(value.slice(caret)).length, before.length - this.padding);
        let kept = 0;
        while (kept < maxKept && before.at(-1 - kept) === after.at(-1 - kept) && isSimple(after.at(-1 - kept))) kept++;

        const maxSame = Math.min(before.length, after.length) - kept;
        let same = 0;
        while (same < maxSame && before[same] === after[same]) same++;

        const text = after.slice(same, after.length - kept).join('');
        const paddingLost = same < this.padding;
        let backspaces = before.length - kept - Math.max(same, this.padding);
        // Deleting past the start is one Backspace, even if the keyboard took a whole run of padding.
        if (paddingLost && !text) backspaces++;

        const move = this.afterCursor - kept;
        this.afterCursor = kept;
        this.padding = Math.min(this.padding, same);
        this.current = value;
        return { move, backspaces, text };
    }
}
