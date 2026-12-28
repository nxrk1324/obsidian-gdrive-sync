import { test } from "node:test";
import assert from "node:assert/strict";
import {
  planApply, makeSnapshot, encodePairing, decodePairing, conflictCopyPath,
} from "../src/shared";

const snap = (files: Record<string, string>, tombstones: string[] = []) =>
  makeSnapshot("g1", "a@example.com", "A", 1, files, tombstones);

test("remote new/changed writes when local at base", () => {
  const a = planApply({ "x.md": "1" }, { "x.md": "1" }, snap({ "x.md": "2", "y.md": "n" }));
  assert.deepEqual(a.map((x) => x.op), ["write", "write"]);
});

test("both changed -> conflict copy, local untouched", () => {
  const a = planApply({ "x.md": "1" }, { "x.md": "mine" }, snap({ "x.md": "theirs" }));
  assert.equal(a[0].op, "conflict-copy");
  assert.equal(conflictCopyPath("x.md", "A"), "x (衝突副本 A).md");
});

test("tombstone is authoritative, modified local preserved as copy", () => {
  assert.equal(planApply({ "x.md": "1" }, { "x.md": "1" }, snap({}, ["x.md"]))[0].op, "delete");
  const a = planApply({ "x.md": "1" }, { "x.md": "edited" }, snap({}, ["x.md"]));
  assert.deepEqual(a, [{ op: "delete-preserve-copy", path: "x.md", content: "edited", binary: false }]);
  // Originator case: deleter snapshot base has no entry, still deletes.
  assert.equal(planApply({}, { "x.md": "1" }, snap({}, ["x.md"]))[0].op, "delete");
});

test("locally deleted path never resurrects from stale peer", () => {
  // Peer still has the file, unchanged or edited after deletion.
  assert.equal(planApply({ "x.md": "1" }, {}, snap({ "x.md": "1" }), ["x.md"]).length, 0);
  assert.equal(planApply({ "x.md": "1" }, {}, snap({ "x.md": "edited" }), ["x.md"]).length, 0);
  const bin = makeSnapshot("g1","b@example.com","B",2,{},[],{}, {"img.png":"QQ=="}, {});
  assert.equal(planApply({}, {}, bin, ["img.png"]).length, 0);
});

test("unchanged remote does nothing", () => {
  assert.equal(planApply({ "x.md": "1" }, { "x.md": "mine" }, snap({ "x.md": "1" })).length, 0);
});

test("member edit of originator file applies via ancestor base", () => {
  // A originated x.md=v1; B edited it. A's last-applied base for B has no
  // x.md, but B's snapshot carries ancestor v1 and A local is still v1.
  const remote = makeSnapshot("g1", "b@example.com", "B", 2, { "x.md": "v1+reply" }, [], { "x.md": "v1" });
  const a = planApply({}, { "x.md": "v1" }, remote);
  assert.deepEqual(a, [{ op: "write", path: "x.md", content: "v1+reply" }]);
  // If A also edited since v1, still conflict-copy, never overwrite.
  const c = planApply({}, { "x.md": "v1+mine" }, remote);
  assert.equal(c[0].op, "conflict-copy");
});

test("pairing round trip", () => {
  const p = { kind: "od-sync-pairing" as const, groupId: "g", inviterEmail: "a@b.c", inviterName: "A", actorFileId: "id1" };
  assert.deepEqual(decodePairing(encodePairing(p)), p);
});

test("binary attachment writes and conflicts", () => {
  const remote = makeSnapshot("g1","b@example.com","B",2,{},[],{}, {"img.png":"QUJD"}, {"img.png":"QQ=="});
  assert.deepEqual(planApply({}, {"img.png":"QQ=="}, remote),
    [{op:"write",path:"img.png",content:"QUJD",binary:true}]);
  assert.equal(planApply({}, {"img.png":"WVo="}, remote)[0].op, "conflict-copy");
  assert.equal(planApply({}, {}, remote)[0].op, "write");
});

test("pairing carries group name and folder for multi-group separation", () => {
  const code = encodePairing({ kind: "od-sync-pairing", groupId: "g-2", groupName: "家人", folder: "家人", inviterEmail: "a@x", inviterName: "A", actorFileId: "f2" });
  const p = decodePairing(code);
  assert.equal(p.groupName, "家人");
  assert.equal(p.folder, "家人");
  assert.equal(p.groupId, "g-2");
});

test("missing local md self-heals, own deletion sticks", () => {
  // Remote unchanged, local copy gone (personal pull removed it): restore.
  assert.deepEqual(planApply({ "x.md": "1" }, {}, snap({ "x.md": "1" })),
    [{ op: "write", path: "x.md", content: "1" }]);
  // Member deleted it themselves: do not resurrect.
  assert.equal(planApply({ "x.md": "1" }, {}, snap({ "x.md": "1" }), ["x.md"]).length, 0);
});
