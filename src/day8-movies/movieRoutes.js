const express = require("express");
const { z } = require("zod");
const validate = require("../middlewares/validate");
const { authenticateToken, requireOwnership } = require("../day6-auth/authMiddlewares");
const { NotFoundError } = require("../errors/AppError");
const { SAMPLE_MOVIES, GENRES } = require("../day5-react/mockData");

const router = express.Router();

// Demo shared watchlist (kept for backwards compatibility with Day 8 port-recovery tests)
const watchlist = new Set(["mov_01"]);

// Per-user isolated watchlists (enforces authentication + object-level ownership)
const watchlistsByUser = new Map([
  ["usr_alice", new Set(["mov_01", "mov_06"])],
  ["usr_bob", new Set(["mov_02"])],
]);

function resetMovieWatchlist() {
  watchlist.clear();
  watchlist.add("mov_01");
  watchlistsByUser.set("usr_alice", new Set(["mov_01", "mov_06"]));
  watchlistsByUser.set("usr_bob", new Set(["mov_02"]));
}

function getUserWatchlist(userId) {
  if (!watchlistsByUser.has(userId)) {
    watchlistsByUser.set(userId, new Set());
  }
  return watchlistsByUser.get(userId);
}

const recommendationsQuerySchema = z
  .object({
    genre: z.enum(GENRES).default("All"),
    minRating: z.coerce.number().min(0).max(10).default(0),
    sortBy: z.enum(["matchScore", "rating", "year"]).default("matchScore"),
    // Strict string bound prevents ReDoS regex injection and NoSQL operator objects (e.g. q[$ne]=x)
    q: z
      .string()
      .trim()
      .max(64, "Search query cannot exceed 64 characters")
      .regex(/^[a-zA-Z0-9\s\-':]*$/, "Search query contains disallowed characters")
      .optional(),
  })
  .strict();

const safeMovieIdSchema = z
  .string()
  .trim()
  .min(1, "movieId is required")
  .max(32, "movieId cannot exceed 32 characters")
  .regex(/^[a-zA-Z0-9_-]+$/, "movieId contains invalid characters");

const watchlistAddBodySchema = z
  .object({
    movieId: safeMovieIdSchema,
  })
  .strict();

const watchlistParamSchema = z.object({
  movieId: safeMovieIdSchema,
});

const userWatchlistParamsSchema = z.object({
  userId: z
    .string()
    .trim()
    .min(3)
    .max(40)
    .regex(/^[a-zA-Z0-9_-]+$/, "userId contains invalid characters"),
});

const userWatchlistDeleteParamsSchema = userWatchlistParamsSchema.extend({
  movieId: safeMovieIdSchema,
});

/**
 * GET /api/v1/movies/recommendations
 * Filters movies by genre, minRating, and sanitized search text; ranks by matchScore, rating, or year.
 */
router.get(
  "/recommendations",
  validate({ query: recommendationsQuerySchema }),
  (req, res) => {
    const { genre, minRating, sortBy, q } = recommendationsQuerySchema.parse(req.query);

    let results = [...SAMPLE_MOVIES];
    if (genre !== "All") {
      results = results.filter((m) => m.genre === genre);
    }
    if (minRating > 0) {
      results = results.filter((m) => m.rating >= minRating);
    }
    if (q && q.length > 0) {
      const needle = q.toLowerCase();
      results = results.filter(
        (m) =>
          m.title.toLowerCase().includes(needle) ||
          m.tagline.toLowerCase().includes(needle)
      );
    }

    if (sortBy === "matchScore") {
      results.sort((a, b) => b.matchScore - a.matchScore);
    } else if (sortBy === "rating") {
      results.sort((a, b) => b.rating - a.rating);
    } else if (sortBy === "year") {
      results.sort((a, b) => b.year - a.year);
    }

    res.json({
      success: true,
      data: {
        totalMatches: results.length,
        appliedFilters: { genre, minRating, sortBy, ...(q ? { q } : {}) },
        recommendations: results.map((movie) => ({
          ...movie,
          inWatchlist: watchlist.has(movie.id),
        })),
      },
      meta: {
        requestId: req.id,
        algorithm: "cinepulse-ranking-v1",
      },
    });
  }
);

/**
 * SECURED USER-SCOPED WATCHLIST ROUTES (BOLA / IDOR Mitigation)
 * Enforces JWT authentication + object-level ownership (`req.user.id === req.params.userId`).
 */
router.get(
  "/users/:userId/watchlist",
  authenticateToken,
  validate({ params: userWatchlistParamsSchema }),
  requireOwnership("userId"),
  (req, res) => {
    const { userId } = req.params;
    const userSet = getUserWatchlist(userId);
    const items = SAMPLE_MOVIES.filter((m) => userSet.has(m.id));
    res.json({
      success: true,
      data: {
        userId,
        count: items.length,
        items,
      },
      meta: { requestId: req.id },
    });
  }
);

router.post(
  "/users/:userId/watchlist",
  authenticateToken,
  validate({ params: userWatchlistParamsSchema, body: watchlistAddBodySchema }),
  requireOwnership("userId"),
  (req, res, next) => {
    try {
      const { userId } = req.params;
      const { movieId } = req.body;
      const movie = SAMPLE_MOVIES.find((m) => m.id === movieId);
      if (!movie) {
        throw new NotFoundError(`Movie '${movieId}' does not exist in catalog`);
      }

      const userSet = getUserWatchlist(userId);
      userSet.add(movieId);

      res.status(201).json({
        success: true,
        data: {
          userId,
          added: movieId,
          count: userSet.size,
        },
        meta: { requestId: req.id },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.delete(
  "/users/:userId/watchlist/:movieId",
  authenticateToken,
  validate({ params: userWatchlistDeleteParamsSchema }),
  requireOwnership("userId"),
  (req, res) => {
    const { userId, movieId } = req.params;
    const userSet = getUserWatchlist(userId);
    const removed = userSet.delete(movieId);
    res.json({
      success: true,
      data: {
        userId,
        movieId,
        removed,
        count: userSet.size,
      },
      meta: { requestId: req.id },
    });
  }
);

/**
 * Legacy shared watchlist endpoints (preserved for Day 8 port-recovery tests)
 */
router.get("/watchlist", (req, res) => {
  const items = SAMPLE_MOVIES.filter((m) => watchlist.has(m.id));
  res.json({
    success: true,
    data: {
      count: items.length,
      items,
    },
    meta: { requestId: req.id },
  });
});

router.post(
  "/watchlist",
  validate({ body: watchlistAddBodySchema }),
  (req, res, next) => {
    try {
      const { movieId } = req.body;
      const movie = SAMPLE_MOVIES.find((m) => m.id === movieId);
      if (!movie) {
        throw new NotFoundError(`Movie '${movieId}' does not exist in catalog`);
      }

      watchlist.add(movieId);
      res.status(201).json({
        success: true,
        data: {
          added: movieId,
          count: watchlist.size,
        },
        meta: { requestId: req.id },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.delete(
  "/watchlist/:movieId",
  validate({ params: watchlistParamSchema }),
  (req, res) => {
    const { movieId } = req.params;
    const removed = watchlist.delete(movieId);
    res.json({
      success: true,
      data: {
        movieId,
        removed,
        count: watchlist.size,
      },
      meta: { requestId: req.id },
    });
  }
);

module.exports = {
  movieRouter: router,
  resetMovieWatchlist,
};
