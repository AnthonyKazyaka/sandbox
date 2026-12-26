// Phone Trackpad typing: turning changes of the phone's text field into Backspaces and text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TypedText } from '../../phone-trackpad/public/typing.js';

/** Applies each new text to a pretend PC and checks that it ends up showing the same. */
function follow(...texts) {
  const typed = new TypedText();
  const padding = typed.reset();
  let pc = '';
  return texts.map(value => {
    const change = typed.update(padding + value);
    const shown = Array.from(new Intl.Segmenter().segment(pc), s => s.segment);
    pc = shown.slice(0, shown.length - change.backspaces).join('') + change.text;
    assert.equal(pc, value);
    return [change.backspaces, change.text];
  });
}

test('typing, correcting and deleting', () => {
  assert.deepEqual(follow('h', 'hte', 'the ', 'the', 'the', ''), [[0, 'h'], [0, 'te'], [3, 'the '], [1, ''], [0, ''], [3, '']]);
});

test('a change further back retypes the rest', () => {
  assert.deepEqual(follow('hello world', 'hello, world'), [[0, 'hello world'], [6, ', world']]);
});

test('an emoji made of several code points takes one Backspace', () => {
  assert.deepEqual(follow('a👨‍👩‍👧', 'a', 'a👍', 'a👍🏽', 'a'), [[0, 'a👨‍👩‍👧'], [1, ''], [0, '👍'], [1, '👍🏽'], [1, '']]);
});

test('Backspace past the start is passed on, once per change', () => {
  const typed = new TypedText();
  const padding = typed.reset();
  assert.deepEqual(typed.update(padding.slice(1)), { backspaces: 1, text: '' });
  assert.deepEqual(typed.update(padding.slice(2)), { backspaces: 1, text: '' });
  assert.deepEqual(typed.update(`${padding.slice(2)}ab`), { backspaces: 0, text: 'ab' });
  assert.equal(typed.needsReset, false);
  assert.deepEqual(typed.update(''), { backspaces: 3, text: '' }); // Select all, then delete.
  assert.equal(typed.needsReset, true);
});

test('replacing everything does not delete what was on the PC before', () => {
  const typed = new TypedText();
  typed.update(`${typed.reset()}ab`);
  assert.deepEqual(typed.update('x'), { backspaces: 2, text: 'x' });
  assert.equal(typed.needsReset, true);
});
