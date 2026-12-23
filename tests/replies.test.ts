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
