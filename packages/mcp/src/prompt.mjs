import readline from "node:readline/promises";

/** Return true when both stdin and stdout are attached to an interactive terminal. */
export function isInteractiveTerminal(stdin = process.stdin, stdout = process.stdout) {
  return Boolean(stdin?.isTTY && stdout?.isTTY);
}

/** Create an interactive CLI prompter backed by Node's built-in readline/promises interface. */
export function createTerminalPrompter(options = {}) {
  const { stdin = process.stdin, stdout = process.stdout } = options;

  async function askLine(question) {
    const rl = readline.createInterface({ input: stdin, output: stdout });
    try {
      return (await rl.question(question)).trim();
    } finally {
      rl.close();
    }
  }

  return {
    async confirm(question, defaultYes = true) {
      const suffix = defaultYes ? " [Y/n]: " : " [y/N]: ";
      const answer = (await askLine(`${question}${suffix}`)).toLowerCase();
      if (!answer) return defaultYes;
      return answer === "y" || answer === "yes";
    },
    async input(question, defaultValue = "") {
      const suffix = defaultValue ? ` [${defaultValue}]: ` : ": ";
      const answer = await askLine(`${question}${suffix}`);
      return answer || defaultValue;
    },
    async select(question, items, defaultIndex = 0) {
      if (!Array.isArray(items) || items.length === 0) {
        throw Error("No options available to select.");
      }
      const safeDefault =
        defaultIndex >= 0 && defaultIndex < items.length ? defaultIndex : 0;
      stdout.write(`${question}\n`);
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const tag = item.badge ? ` (${item.badge})` : i === safeDefault ? " (default)" : "";
        stdout.write(`  [${i + 1}] ${item.label}${tag}\n`);
      }
      const answer = await askLine(`Enter choice [1-${items.length}, default ${safeDefault + 1}]: `);
      if (!answer) return items[safeDefault].value;
      const numeric = Number.parseInt(answer, 10);
      if (Number.isInteger(numeric) && numeric >= 1 && numeric <= items.length) {
        return items[numeric - 1].value;
      }
      const direct = items.find((item) => item.value === answer || item.label === answer);
      if (direct) return direct.value;
      throw Error(`Invalid selection: ${answer}`);
    },
  };
}
