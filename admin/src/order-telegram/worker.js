"use strict";

const waitForWork = async (work, onTimeout) => {
  let timer;
  try {
    await Promise.race([
      Promise.allSettled(work),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          onTimeout();
          resolve();
        }, 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

module.exports = { waitForWork };
