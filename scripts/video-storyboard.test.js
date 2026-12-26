const test = require('node:test');
const assert = require('node:assert/strict');
const { parseReview } = require('../lib/media/video_storyboard');

const verdict = (over) => JSON.stringify({ specificSubject: true, progression: true, facesAcceptable: true, visibleEnding: true, coverFrame: 5, evidence: 'sign is legible', ...over });

test('a cut without identifiable faces passes', () => assert.equal(parseReview(verdict()).pass, true));
for (const flag of ['specificSubject', 'progression', 'facesAcceptable', 'visibleEnding']) {
  test(`${flag}=false still rejects the cut`, () => {
    const review = parseReview(verdict({ [flag]: false }));
    assert.equal(review.pass, false);
    assert.match(review.evidence, new RegExp(flag));
  });
}
test('a verdict missing the face check is an error, not a pass', () => assert.throws(() => parseReview(verdict({ facesAcceptable: undefined }))));
