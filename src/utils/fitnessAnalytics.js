/**
 * Fitness Coaching Analytics Utilities
 * Context: Workout Plans & Progress Analytics
 */

/**
 * Computes planned training volume and estimated session duration for a workout plan.
 * @param {Array<Object>} exercises - Validated workout plan exercises.
 * @returns {{ totalPlannedSets: number, estimatedDurationMinutes: number }}
 */
function calculatePlannedAnalytics(exercises) {
  const totalPlannedSets = exercises.reduce((sum, ex) => sum + ex.sets, 0);
  const estimatedDurationMinutes = exercises.reduce(
    (sum, ex) => sum + ex.sets * ((ex.targetReps * 4 + ex.restSeconds) / 60),
    10 // 10-minute warm-up buffer
  );

  return {
    totalPlannedSets,
    estimatedDurationMinutes: Math.round(estimatedDurationMinutes),
  };
}

/**
 * Computes progressive overload volume load, training strain index, and kcal expenditure
 * for a completed workout session.
 * @param {Object} logData - Validated progress log payload.
 * @returns {{ totalVolumeLoadKg: number, trainingStrainIndex: number, estimatedEnergyExpenditureKcal: number }}
 */
function calculateSessionAnalytics(logData) {
  const totalVolumeLoadKg = logData.completedExercises.reduce(
    (total, ex) => total + ex.setsCompleted * ex.repsCompleted * ex.weightKg,
    0
  );

  const trainingStrainIndex = Number(
    (logData.durationMinutes * (logData.perceivedRpe / 10)).toFixed(1)
  );

  const estimatedEnergyExpenditureKcal =
    logData.caloriesBurned !== undefined
      ? logData.caloriesBurned
      : Math.round(logData.durationMinutes * 7.5);

  return {
    totalVolumeLoadKg,
    trainingStrainIndex,
    estimatedEnergyExpenditureKcal,
  };
}

/**
 * Aggregates client progress history across logged workout sessions.
 * Guards against division-by-zero when a client has zero logged sessions.
 * @param {Array<Object>} clientLogs - Filtered progress logs for one client.
 * @returns {{ totalSessionsCompleted: number, totalVolumeLoadKg: number, averagePerceivedRpe: number }}
 */
function summarizeClientAnalytics(clientLogs) {
  const totalSessionsCompleted = clientLogs.length;
  const totalVolumeLoadKg = clientLogs.reduce(
    (sum, log) => sum + (log.computedAnalytics?.totalVolumeLoadKg || 0),
    0
  );
  const averagePerceivedRpe =
    totalSessionsCompleted > 0
      ? Number(
          (
            clientLogs.reduce((sum, log) => sum + log.perceivedRpe, 0) /
            totalSessionsCompleted
          ).toFixed(1)
        )
      : 0;

  return {
    totalSessionsCompleted,
    totalVolumeLoadKg,
    averagePerceivedRpe,
  };
}

module.exports = {
  calculatePlannedAnalytics,
  calculateSessionAnalytics,
  summarizeClientAnalytics,
};
