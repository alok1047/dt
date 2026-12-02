const express = require("express");
const { z } = require("zod");
const validate = require("../middlewares/validate");
const { NotFoundError } = require("../errors/AppError");
const { SAMPLE_MOVIES, GENRES } = require("../day5-react/mockData");

const router = express.Router();

// In-memory watchlist store for the Movie Discovery API prototype
const watchlist = new Set(["mov_01"]);

function resetMovieWatchlist() {
  watchlist.clear();
  watchlist.add("mov_01");
}

const recommendationsQuerySchema = z.object({
  genre: z.enum(GENRES).default("All"),
  minRating: z.coerce.number().min(0).max(10).default(0),
  sortBy: z.enum(["matchScore", "rating", "year"]).default("matchScore"),
});

const watchlistAddBodySchema = z.object({
  movieId: z.string().trim().min(1, "movieId is required"),
});

const watchlistParamSchema = z.object({
  movieId: z.string().trim().min(1, "movieId is required"),
});

/**
 * GET /api/v1/movies/recommendations
 * Filters movies by genre and minRating, and ranks by matchScore, rating, or year.
 */
router.get(
  "/recommendations",
  validate({ query: recommendationsQuerySchema }),
  (req, res) => {
    const { genre, minRating, sortBy } = recommendationsQuerySchema.parse(req.query);

    let results = [...SAMPLE_MOVIES];
    if (genre !== "All") {
      results = results.filter((m) => m.genre === genre);
    }
    if (minRating > 0) {
      results = results.filter((m) => m.rating >= minRating);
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
        appliedFilters: { genre, minRating, sortBy },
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
 * GET /api/v1/movies/watchlist
 * Returns all movies saved in the user's watchlist.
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

/**
 * POST /api/v1/movies/watchlist
 * Adds a movie to the watchlist.
 */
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

/**
 * DELETE /api/v1/movies/watchlist/:movieId
 * Removes a movie from the watchlist.
 */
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
