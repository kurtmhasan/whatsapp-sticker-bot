/**
 * Single-worker job queue: runs one job at a time (small VPSes have a single
 * CPU core, so never run several ffmpeg / AI jobs in parallel) and tracks how
 * many jobs each user has waiting so one person can't fill the queue.
 * @param {{ maxPerUser: number }} options
 */
export function createJobQueue({ maxPerUser }) {
  let tail = Promise.resolve();
  let pending = 0;
  const perUser = new Map();

  /**
   * Queue a job for a user.
   * accepted=false: the user already has maxPerUser jobs waiting/running.
   * accepted=true: `ahead` jobs run before this one; `done` settles when it finishes.
   * @param {string} userId
   * @param {() => Promise<unknown>} task
   */
  function add(userId, task) {
    const userPending = perUser.get(userId) || 0;
    if (userPending >= maxPerUser) {
      return { accepted: false, userPending };
    }

    const ahead = pending;
    pending += 1;
    perUser.set(userId, userPending + 1);

    const done = tail.then(task).finally(() => {
      pending -= 1;
      const left = perUser.get(userId) - 1;
      if (left > 0) perUser.set(userId, left);
      else perUser.delete(userId);
    });
    // A failed job must not stop the jobs behind it.
    tail = done.catch(() => {});
    return { accepted: true, ahead, done };
  }

  return {
    add,
    /** Jobs waiting or running. */
    get size() {
      return pending;
    },
  };
}
