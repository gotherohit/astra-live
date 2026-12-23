import { describe, expect, it } from 'vitest';
import { acknowledges, closesDrawing, isQuestion, parseApproval } from '../src/brain/replies';

describe('answers to an approval card', () => {
  it.each([
    ['Yes.', 'yes'],
    ['Approve.', 'yes'],
    ['Yeah, approve this task.', 'yes'],
    ['yes please go ahead', 'yes'],
    ['Okay, do it.', 'yes'],
    ['No problem, go ahead', 'yes'],
    ['haan, kar do', 'yes'],
    ['Allow for this task', 'yes-for-task'],
    ['Yes, allow all', 'yes-for-task'],
    ['No.', 'no'],
    ["Don't do it", 'no'],
    ["Don't approve it", 'no'],
    ['No, change Friday to Monday', 'no-and-more'],
    ['Not approved. Use your own manually and paint to draw.', 'no-and-more'],
    ['Ignore it and draw manually', 'no-and-more'],
    ['Skip that, draw it yourself', 'no-and-more'],
    ['I do not approve this, use the brush', 'no-and-more'],
    ['No, draw it by hand', 'no-and-more'],
    ['Draw it by hand', null],
    ['Do it manually', null],
    ['Use the blue one instead', null],
    ['Not approved', 'no'],
    ['I said no', 'no'],
    ['Denied.', 'no'],
    ['नहीं।', 'no'],
    ['मत करो', 'no'],
    ['अप्रूव मत करो', 'no'],
    ['डिनाई। हाथ से बनाओ', 'no-and-more'],
    ['हाँ', 'yes'],
    ['हां, कर दो', 'yes'],
    ['क्या हुआ?', null],
    ['Why not approve it', null],
    ['Yes, but use the blue one instead', null],
    ['There is no milk', null],
    ['Yesterday I saw a nice one', null],
    ['Okay so what is this one', null],
    ['ok this', null],
    ['yes but not that one', null],
    ['approve the other file', null],
    ['', null]
  ])('"%s" -> %s', (words, expected) => {
    expect(parseApproval(words)).toBe(expected);
  });
});

describe('closing a drawing', () => {
  it.each([
    ['Close it.', true],
    ['Okay, close.', true],
    ['okay you can close the explanation now', true],
    ['Clear the screen', true],
    ['hide all the arrows please', true],
    ['remove that from the screen', true],
    ['Take it away', true],
    ['close Chrome', false],
    ['close the window', false],
    ['close the tab', false],
    ['delete the second clip', false],
    ['draw it better', false]
  ])('"%s" -> %s', (words, expected) => {
    expect(closesDrawing(words)).toBe(expected);
  });

  it('notices when the user seems finished', () => {
    expect(['Okay, got it.', 'Thanks!', 'Makes sense, thank you'].every(acknowledges)).toBe(true);
    expect(['Okay now add a database', 'Great, open Chrome'].some(acknowledges)).toBe(false);
  });
});

it('tells a question that needs an answer from a polite ending', () => {
  expect(['Which date do you want?', 'Tell me what part you’d like changed.'].every(isQuestion)).toBe(true);
  expect(['Done', 'Done. Anything else?', "I'm ready for your next instruction."].some(isQuestion)).toBe(false);
});
