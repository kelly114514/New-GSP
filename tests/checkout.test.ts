import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { decodeFile, encodeNgsp } from '../src/gsp/codec';

it.each(['acceptance/30-演示课件.ngsp', 'demo/演示课件.ngsp'])('%s 检出时保留 LF，并可读回历史 CRLF 文件头', file => {
  const bytes = readFileSync(file);
  expect(bytes.subarray(0, 6).toString()).toBe('NGSP1\n');
  const original = decodeFile(bytes, file);
  const legacy = Buffer.concat([Buffer.from('NGSP1\r\n'), bytes.subarray(6)]);
  const loaded = decodeFile(legacy, file);
  expect(loaded.doc).toEqual(original.doc);
  expect(Buffer.from(encodeNgsp(loaded.doc)).subarray(0, 6).toString()).toBe('NGSP1\n');
  expect(() => decodeFile(Buffer.from('NGSP1\r\n{}'), file)).toThrow();
  expect(() => decodeFile(Buffer.concat([Buffer.from('NGSP1\r'), bytes.subarray(6)]), file)).toThrow();
});
