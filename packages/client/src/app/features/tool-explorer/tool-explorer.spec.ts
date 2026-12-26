import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { API_CONFIG } from '../../core/tokens/api-config';
import { ToolExplorer } from './tool-explorer';

/**
 * External templateUrl components do not compile under this JIT setup (see
 * AGENTS.md), so the class is driven directly and the test reads what the
 * template binds to.
 */
describe('ToolExplorer tool list', () => {
  let page: ToolExplorer;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_CONFIG, useValue: { baseUrl: 'http://localhost:3000/api' } },
      ],
    });
    page = TestBed.runInInjectionContext(() => new ToolExplorer());
    http = TestBed.inject(HttpTestingController);
    TestBed.tick();
  });

  afterEach(() => http.verify());

  function openingRequest() {
    return http.expectOne('http://localhost:3000/api/tools/search');
  }

  it('asks for the whole registry on open and groups it by category', async () => {
    const request = openingRequest();
    expect(request.request.body).toEqual({ query: '', limit: 20 });

    request.flush({
      count: 2,
      tools: [
        { name: 'search_tools', description: '', category: 'meta' },
        { name: 'generate_code', description: '', category: 'devtools' },
      ],
    });
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.groupedCategories()).toEqual(['devtools', 'meta']);
    expect(page.toolListError()).toBeNull();
  });

  it('reports a failed load instead of breaking the page', async () => {
    openingRequest().flush('boom', { status: 500, statusText: 'Internal Server Error' });
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.tools()).toEqual([]);
    expect(page.toolListError()).toContain('500');
  });
});
