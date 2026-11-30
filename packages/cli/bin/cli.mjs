#!/usr/bin/env node
import { runCli } from "@supabeast/mcp";

const exitCode = await runCli(process.argv.slice(2));
process.exitCode = exitCode;
