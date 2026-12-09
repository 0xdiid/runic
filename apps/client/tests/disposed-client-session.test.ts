// @test-environment: unit
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const source = ts.createSourceFile('OsrsClient.ts',readFileSync(new URL('../game/OsrsClient.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true);
const client = source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='OsrsClient') as ts.ClassDeclaration;
const method = client.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(source)==='isLoggedIn')!;
const states = {LOADING_GAME:25,LOGGED_IN:30,RECONNECTING:40,PLEASE_WAIT:45};
const Harness = new Function('GameState',ts.transpileModule(`class Harness { ${method.getText(source)} }; return Harness;`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(states);
for(const gameState of Object.values(states)) {
    const instance = Object.assign(new Harness(),{gameState,disposed:false});
    assert.equal(instance.isLoggedIn(),true);
    instance.disposed=true;
    assert.equal(instance.isLoggedIn(),false,'late callbacks cannot treat disposed client as an active session');
}
console.log('Disposed clients reject logged-in session work');
