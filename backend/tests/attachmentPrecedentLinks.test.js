import assert from 'node:assert/strict';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { runLegalIntelligenceEngine } from '../src/controllers/aiChatController.js';
import Case from '../src/models/Case.js';
import OtherCaseLaw from '../src/models/OtherCaseLaw.js';
import logger from '../src/utils/logger.js';

test('attached-order research links only exact, accessible case records', async t => {
  const originalApiKey = process.env.GEMINI_API_KEY;
  const originalState = mongoose.connection.readyState;
  process.env.GEMINI_API_KEY = 'test';
  mongoose.connection.readyState = 1;
  t.after(() => {
    mongoose.connection.readyState = originalState;
    if (originalApiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalApiKey;
  });

  const modelReply = [
    '#### 1. Substantial justice',
    '- Citation: PLD 2006 SC 697',
    '- Parallel citation: 2006 PLD SC 697',
    '- Citation: 2021 SCMR 100',
    '- Citation: 2011 PTD 770',
    '- Citation: PLD 2006 Lahore 697',
    '[Generated PDF](https://example.test/guess.pdf)'
  ].join('\n');
  const gemini = t.mock.method(globalThis, 'fetch', async () => ({
    json: async () => ({ candidates: [{ content: { parts: [{ text: modelReply }] } }] })
  }));

  const query = records => ({
    select() { return this; },
    hint() { return this; },
    limit() { return this; },
    maxTimeMS() { return this; },
    lean: async () => records
  });
  const cases = t.mock.method(Case, 'find', filter => {
    assert.equal(filter.isDeleted, false);
    assert.ok(filter.mapYearPage.$in.includes('PLD 2006 SC 697'));
    assert.ok(!filter.mapYearPage.$in.includes('2006 PLD 697'));
    return query([
      { _id: 'case-1', mapYearPage: ['2006 PLD SC 697'], attachments: [{ url: '/uploads/judgment(1).pdf' }] },
      { _id: 'case-2', mapYearPage: ['2011 PTD 770'], attachments: [{ url: 'javascript:untrusted.pdf' }] }
    ]);
  });
  const archives = t.mock.method(OtherCaseLaw, 'find', filter => {
    assert.equal(filter.isDeleted, false);
    return query([
      {
        _id: 'archive-1',
        citation: '2021 SCMR 100',
        caseNoLink: 'https://www.supremecourt.gov.pk/judgments/order',
        downloadLink: 'https://www.supremecourt.gov.pk/judgments/order.pdf'
      }
    ]);
  });

  const attachment = [{ name: 'Appeal.pdf', type: 'application/pdf', text: 'The appeal challenges an assessment order.' }];
  const ask = (message, user) => runLegalIntelligenceEngine(message, null, attachment, user);
  const request = 'NEED FAVORABLE CASE LAWS FOR THE ATTACHED ORDER';
  const result = await ask(request, { displayCase: true });
  const sources = result.text.split('### Cited Case Documents')[1];
  assert.ok(sources);
  assert.match(sources, /\[Open judgment PDF\]\(\/uploads\/judgment%281%29\.pdf\)/);
  assert.match(sources, /\[Open judgment PDF\]\(https:\/\/www\.supremecourt\.gov\.pk\/judgments\/order\.pdf\)/);
  assert.match(sources, /2011 PTD 770.*\[Open case record\]\(\/cases\/view\/case-2\) \(PDF unavailable\)/);
  assert.match(sources, /PLD 2006 Lahore 697 · No case document verified in SLD\./i);
  assert.equal(sources.match(/PLD 2006 SC 697/g).length, 1);
  assert.doesNotMatch(result.text, /example\.test|javascript:/);
  assert.equal(gemini.mock.callCount(), 1);

  assert.doesNotMatch((await ask(request, { displayCase: false })).text, /Cited Case Documents|\/uploads\//);
  assert.equal((await ask('MAKE SUMMARY OF THIS CASE LAW', { displayCase: true })).text, modelReply);
  assert.equal(cases.mock.callCount(), 1);
  assert.equal(archives.mock.callCount(), 1);

  archives.mock.mockImplementation(() => ({
    ...query([]),
    lean: async () => { throw new Error('lookup timed out'); }
  }));
  t.mock.method(logger, 'warn', () => {});
  const partialResult = await ask(request, { displayCase: true });
  assert.match(partialResult.text, /\[Open judgment PDF\]\(\/uploads\/judgment%281%29\.pdf\)/);
  assert.match(partialResult.text, /2021 SCMR 100 · No case document verified in SLD\./);
});
