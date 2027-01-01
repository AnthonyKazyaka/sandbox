// Phone Trackpad typing: turning changes of the phone's text field into Backspaces and text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TypedText } from '../../phone-trackpad/public/typing.js';

const split = text => Array.from(new Intl.Segmenter().segment(text), s => s.segment);

/**
 * Applies each new text to a pretend PC and checks that it ends up showing the same. "|" marks the
 * phone's cursor if it is not at the end.
 */
function follow(...texts) {
  const typed = new TypedText();
  const padding = typed.reset();
  let pc = [];
  let cursor = 0;
  return texts.map(marked => {
    const value = marked.replace('|', '');
    const caret = marked.includes('|') ? marked.indexOf('|') : value.length;
    const { move, backspaces, text } = typed.update(padding + value, padding.length + caret);
    cursor += move;
    assert.ok(cursor - backspaces >= 0 && cursor <= pc.length, 'the cursor stays inside the text');
    pc = split([...pc.slice(0, cursor - backspaces), text, ...pc.slice(cursor)].join(''));
    cursor += split(text).length - backspaces;
    assert.equal(pc.join(''), value);
    return move ? [backspaces, text, move] : [backspaces, text];
  });
}

test('typing, correcting and deleting', () => {
  assert.deepEqual(follow('h', 'hte', 'the ', 'the', 'the', ''), [[0, 'h'], [0, 'te'], [3, 'the '], [1, ''], [0, ''], [3, '']]);
});

test('a change further back retypes the rest', () => {
  assert.deepEqual(follow('hello world', 'hello, world'), [[0, 'hello world'], [6, ', world']]);
});

test('editing in the middle moves the cursor there and leaves the rest alone', () => {
  assert.deepEqual(follow('hello world', 'hell| world', 'hel| world', 'help| world', 'help world!', 'help wo|ld!'),
    [[0, 'hello world'], [1, '', -6], [1, ''], [0, 'p'], [0, '!', 6], [1, '', -3]]);
  assert.deepEqual(follow('aaa', 'aa|aa', 'a|aa'), [[0, 'aaa'], [0, 'a', -2], [1, '']]);
  assert.deepEqual(follow('one two', '| two', 'three| two'), [[0, 'one two'], [3, '', -4], [0, 'three']]);
});

test('text that arrow keys may not pass reliably is typed again', () => {
  assert.deepEqual(follow('ab👍🏽cd', 'a|👍🏽cd', 'a👍🏽cde'), [[0, 'ab👍🏽cd'], [2, '👍🏽', -2], [0, 'e', 2]]);
  assert.deepEqual(follow('abשלום', 'a|שלום'), [[0, 'abשלום'], [5, 'שלום']]);
});

test('an emoji made of several code points takes one Backspace', () => {
  assert.deepEqual(follow('a👨‍👩‍👧', 'a', 'a👍', 'a👍🏽', 'a'), [[0, 'a👨‍👩‍👧'], [1, ''], [0, '👍'], [1, '👍🏽'], [1, '']]);
});

test('Backspace past the start is passed on, once per change', () => {
  const typed = new TypedText();
  const padding = typed.reset();
  assert.deepEqual(typed.update(padding.slice(1)), { move: 0, backspaces: 1, text: '' });
  assert.deepEqual(typed.update(padding.slice(2)), { move: 0, backspaces: 1, text: '' });
  assert.deepEqual(typed.update(`${padding.slice(2)}ab`), { move: 0, backspaces: 0, text: 'ab' });
  assert.deepEqual(typed.update(`${padding.slice(3)}ab`, 97), { move: -2, backspaces: 1, text: '' });
  assert.equal(typed.needsReset, false);
  assert.deepEqual(typed.update(''), { move: 2, backspaces: 3, text: '' }); // Select all, then delete.
  assert.equal(typed.needsReset, true);
});

test('replacing everything does not delete what was on the PC before', () => {
  const typed = new TypedText();
  typed.update(`${typed.reset()}ab`);
  assert.deepEqual(typed.update('x'), { move: 0, backspaces: 2, text: 'x' });
  assert.equal(typed.needsReset, true);
});
