// An entry for test/testing/starter.test.ts: reports what the starter handed to it.
console.log(
  JSON.stringify({
    args: process.argv.slice(2),
    home: process.env.HOME,
    gettyHome: process.env.GETTY_HOME,
    cwd: process.cwd(),
    keep: process.env.KEEP_ME ?? null,
  }),
);
