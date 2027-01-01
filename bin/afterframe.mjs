#!/usr/bin/env node
import {readFileSync} from "node:fs";
import {compilePolicy, compileTimeline} from "../src/compiler.mjs";

const usage = "Usage: afterframe timeline SOURCE.scene\n       afterframe policy CONTRACTS.json SOURCE.scene";
const decoder = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true});

function readText(path) {
  const bytes = readFileSync(path);
  try {
    return decoder.decode(bytes);
  } catch {
    throw new Error(path + ": invalid UTF-8");
  }
}

function policy(registry, filename) {
  const text = readText(registry);
  let contracts;
  try {
    contracts = JSON.parse(text);
  } catch {
    throw new Error(registry + ": invalid JSON");
  }
  const source = readText(filename);
  try {
    return compilePolicy(source, {contracts, filename});
  } catch (error) {
    if (error instanceof TypeError) throw new Error(registry + ": " + error.message);
    throw error;
  }
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "timeline" && args.length === 1) {
    const [filename] = args;
    console.log(JSON.stringify(compileTimeline(readText(filename), {filename})));
  } else if (command === "policy" && args.length === 2) {
    console.log(JSON.stringify(policy(...args)));
  } else if (command === "--help") {
    console.log(usage);
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
