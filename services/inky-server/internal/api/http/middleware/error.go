package middleware

import (
	"log/slog"

	"github.com/gin-gonic/gin"
)

func ErrorHandler() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Next()

		if len(c.Errors) > 0 {
			slog.Error("Request error", "path", c.FullPath(), "method", c.Request.Method)

			if !c.Writer.Written() {
				c.JSON(500, gin.H{
					"error": "Internal server error",
				})
			}
		}
	}
}
