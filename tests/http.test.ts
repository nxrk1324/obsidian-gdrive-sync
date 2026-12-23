import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bytesBody,
  formBody,
  isOkStatus,
  makeHttpResponse,
  parseJson,
} from "../src/http";

test("http response: status, case-insensitive headers, json, binary", () => {
  const data = new Uint8Array([0, 1, 2, 250]);
  const res = makeHttpResponse(308, { range: "bytes=0-3" }, bytesBody(data));
  assert.equal(isOkStatus(res.status), false);
  assert.equal(isOkStatus(200), true);
  assert.equal(res.header("Range"), "bytes=0-3");
  assert.equal(res.header("missing"), null);
  assert.deepEqual(new Uint8Array(res.arrayBuffer), data);

  const json = makeHttpResponse(
    200,
    {},
    bytesBody(new TextEncoder().encode('{"id":"x"}')),
  );
  assert.deepEqual(json.json<{ id: string }>(), { id: "x" });
  assert.equal(json.text, '{"id":"x"}');
});

test("formBody encodes OAuth params; parseJson is typed", () => {
  const body = formBody({ grant_type: "urn:ietf:params:oauth:grant-type:device_code" });
  assert.match(decodeURIComponent(body), /grant_type=urn:ietf/);
  assert.deepEqual(parseJson<{ a: number }>('{"a":1}'), { a: 1 });
});
