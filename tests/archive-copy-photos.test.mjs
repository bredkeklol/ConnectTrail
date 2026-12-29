import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('../app/archive-copy-photos.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const module={exports:{}};new Function('module','exports',compiled)(module,module.exports);
const {resolveArchiveCopyPhotos,resolveArchiveCopyCover,resolvePublishedCover}=module.exports;

const album=[{id:'p1'},{id:'p2'},{id:'p3'},{id:'p4'}];

test('archive copy keeps every album photo instead of only the cover',()=>{
  const copied=resolveArchiveCopyPhotos(album,[album[2]]);
  assert.equal(copied.length,4);
  assert.deepEqual(copied.map(photo=>photo.id),['p1','p2','p3','p4']);
});

test('republishing a stale working copy restores all archived photos',()=>{
  const published=resolveArchiveCopyPhotos(album,[album[1]]);
  assert.deepEqual(published.map(photo=>photo.id),['p1','p2','p3','p4']);
});

test('copy falls back to existing photos when the archive album is empty',()=>{
  const existing=[{id:'only'}];
  assert.deepEqual(resolveArchiveCopyPhotos([],existing),existing);
  assert.deepEqual(resolveArchiveCopyPhotos([],undefined),[]);
});

test('chosen archive photo becomes the copy cover and missing choices fall back to the first photo',()=>{
  assert.equal(resolveArchiveCopyCover(['p3','p1'],album),'p3');
  assert.equal(resolveArchiveCopyCover([undefined,'p1'],album),'p1');
  assert.equal(resolveArchiveCopyCover(['deleted',undefined],album),'p1');
  assert.equal(resolveArchiveCopyCover([],[]),undefined);
});

test('republished archive event cover uses the first album photo',()=>{
  assert.equal(resolvePublishedCover(album,album,['p3']),'p1');
  assert.equal(resolvePublishedCover(album,album,['p4','p2']),'p1');
});

test('regular published event keeps its chosen cover',()=>{
  assert.equal(resolvePublishedCover([],album,['p3']),'p3');
  assert.equal(resolvePublishedCover([],album,[undefined]),'p1');
});
