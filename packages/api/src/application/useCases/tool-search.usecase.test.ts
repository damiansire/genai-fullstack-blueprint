// Stability: 1 - Experimental (node:test)
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dbService, getToolByName } from '../../infrastructure/database/db.js';
import { RegisterToolUseCase } from './tool-search.usecase.js';

const tool = { name: 'unit_tool', description: 'registered from a test', schema: {} };

describe('RegisterToolUseCase', () => {
  before(() => {
    process.env['DB_PATH'] = ':memory:';
  });
  after(() => dbService.close());

  it('says that the tool was not saved when the database cannot write', async () => {
    dbService.close();
    await assert.rejects(new RegisterToolUseCase().execute(tool), {
      name: 'ApiError',
      statusCode: 503,
    });
  });

  it('says that it is registered once it is in the database', async () => {
    dbService.initialize();
    assert.deepEqual(await new RegisterToolUseCase().execute(tool), {
      registered: true,
      name: tool.name,
    });
    assert.equal(getToolByName(tool.name)?.description, tool.description);
  });
});
