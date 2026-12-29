package db

import (
	"database/sql"
	"fmt"
	"log"
	"strconv"
	"strings"

	_ "github.com/lib/pq"
	"github.com/windowsfreak/leben/internal/config"
	"github.com/windowsfreak/leben/internal/models"
)

// EmbeddingDim is the vector dimension for the configured embedding model (Harrier-OSS-v1-270M).
const EmbeddingDim = 640

type DB struct {
	*sql.DB
}

func Init(cfg *config.Config) (*DB, error) {
	connStr := fmt.Sprintf(
		"host=%s port=%d user=%s password=%s dbname=%s sslmode=%s",
		cfg.Database.Host,
		cfg.Database.Port,
		cfg.Database.User,
		cfg.Database.Password,
		cfg.Database.DBName,
		cfg.Database.SSLMode,
	)

	sqlDB, err := sql.Open("postgres", connStr)
	if err != nil {
		return nil, fmt.Errorf("database connection error: %w", err)
	}

	if err := sqlDB.Ping(); err != nil {
		return nil, fmt.Errorf("database ping error: %w", err)
	}

	database := &DB{DB: sqlDB}

	if err := database.Migrate(); err != nil {
		return nil, fmt.Errorf("database migration failed: %w", err)
	}

	return database, nil
}

func (db *DB) Migrate() error {
	log.Println("Ensuring pgvector extension...")
	if _, err := db.Exec("CREATE EXTENSION IF NOT EXISTS vector;"); err != nil {
		return fmt.Errorf("failed to enable pgvector extension: %w", err)
	}

	log.Println("Ensuring 'tiles' table...")
	query := fmt.Sprintf(`
		CREATE TABLE IF NOT EXISTS tiles (
			id SERIAL PRIMARY KEY,
			name VARCHAR(100) NOT NULL,
			language VARCHAR(10) NOT NULL,
			tags TEXT[] NOT NULL,
			title VARCHAR(255) NOT NULL,
			html_teaser TEXT NOT NULL,
			summary TEXT NOT NULL,
			link VARCHAR(1024),
			type VARCHAR(50) NOT NULL DEFAULT 'doc',
			content_file VARCHAR(255),
			visible BOOLEAN NOT NULL DEFAULT TRUE,
			secret VARCHAR(255) NOT NULL DEFAULT '',
			accent_color VARCHAR(50) NOT NULL DEFAULT '#fbbf24',
			background TEXT,
			embedding vector(%d),
			sort_order INT NOT NULL DEFAULT 100,
			created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
			CONSTRAINT unique_name_language UNIQUE (name, language)
		);
	`, EmbeddingDim)
	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to create tiles table: %w", err)
	}

	// Ensure secret column exists if upgrading from older schema
	_, _ = db.Exec("ALTER TABLE tiles ADD COLUMN IF NOT EXISTS secret VARCHAR(255) NOT NULL DEFAULT '';")

	log.Println("Ensuring 'api_tokens' table...")
	query = `
		CREATE TABLE IF NOT EXISTS api_tokens (
			id SERIAL PRIMARY KEY,
			name VARCHAR(100) NOT NULL,
			token_hash VARCHAR(64) NOT NULL UNIQUE,
			created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
			last_used_at TIMESTAMP,
			expires_at TIMESTAMP,
			revoked_at TIMESTAMP
		);
	`
	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to create api_tokens table: %w", err)
	}

	// Ensure credential metadata columns for session/device management
	_, _ = db.Exec("ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'device';")
	_, _ = db.Exec("ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS user_agent VARCHAR(255) NOT NULL DEFAULT '';")
	_, _ = db.Exec("ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS ip VARCHAR(64) NOT NULL DEFAULT '';")

	log.Println("Ensuring 'device_grants' table...")
	query = `
		CREATE TABLE IF NOT EXISTS device_grants (
			id SERIAL PRIMARY KEY,
			device_code_hash VARCHAR(64) NOT NULL UNIQUE,
			user_code VARCHAR(9) NOT NULL,
			status VARCHAR(20) NOT NULL DEFAULT 'pending',
			token_id INT REFERENCES api_tokens(id),
			created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
			expires_at TIMESTAMP NOT NULL
		);
	`
	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to create device_grants table: %w", err)
	}
	if _, err := db.Exec("CREATE INDEX IF NOT EXISTS device_grants_user_code_idx ON device_grants (user_code, status);"); err != nil {
		log.Printf("Warning: device_grants index creation issue (non-fatal): %v", err)
	}

	// Check and migrate vector dimension to EmbeddingDim (640) if upgrading from another dimension
	var currentDim int
	err := db.QueryRow("SELECT atttypmod FROM pg_attribute WHERE attrelid = 'tiles'::regclass AND attname = 'embedding';").Scan(&currentDim)
	if err == nil && currentDim > 0 && currentDim != EmbeddingDim {
		log.Printf("Migrating tiles embedding column from dimension %d to %d...", currentDim, EmbeddingDim)
		if _, err := db.Exec("DROP INDEX IF EXISTS tiles_embedding_hnsw_idx;"); err != nil {
			log.Printf("Warning: failed to drop HNSW index before migration: %v", err)
		}
		if _, err := db.Exec("UPDATE tiles SET embedding = NULL;"); err != nil {
			log.Printf("Warning: failed to clear existing embeddings before migration: %v", err)
		}
		if _, err := db.Exec(fmt.Sprintf("ALTER TABLE tiles ALTER COLUMN embedding TYPE vector(%d);", EmbeddingDim)); err != nil {
			log.Printf("Warning: failed to alter embedding column to vector(%d): %v", EmbeddingDim, err)
		} else {
			log.Printf("Successfully migrated tiles embedding column to vector(%d). Tiles need vector refresh.", EmbeddingDim)
		}
	}

	log.Println("Ensuring HNSW vector index...")
	if _, err := db.Exec("CREATE INDEX IF NOT EXISTS tiles_embedding_hnsw_idx ON tiles USING hnsw (embedding vector_cosine_ops);"); err != nil {
		log.Printf("Warning: HNSW index creation issue (non-fatal): %v", err)
	}

	// Clean up any literal quote characters that were serialized into tags arrays
	if _, err := db.Exec(`UPDATE tiles SET tags = (
		SELECT coalesce(array_agg(trim(both '"' from elem)), '{}')
		FROM unnest(tags) as elem
		WHERE trim(both '"' from elem) != ''
	) WHERE tags::text LIKE '%"%';`); err != nil {
		log.Printf("Warning: tags quote cleanup issue (non-fatal): %v", err)
	}

	return nil
}

// Helpers for PostgreSQL array and vector string conversions

func VectorToString(v []float64) string {
	if len(v) == 0 {
		return "[0" + strings.Repeat(",0", EmbeddingDim-1) + "]"
	}
	strs := make([]string, len(v))
	for i, val := range v {
		strs[i] = strconv.FormatFloat(val, 'f', -1, 64)
	}
	return "[" + strings.Join(strs, ",") + "]"
}

func StringToVector(s string) []float64 {
	s = strings.Trim(s, "[]")
	if s == "" {
		return nil
	}
	parts := strings.Split(s, ",")
	res := make([]float64, 0, len(parts))
	for _, p := range parts {
		f, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
		if err == nil {
			res = append(res, f)
		}
	}
	return res
}

func TagsToPostgres(tagsStr string) string {
	parts := strings.Split(tagsStr, ",")
	cleaned := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		p = strings.Trim(p, "\"")
		p = strings.ReplaceAll(p, "\"", "")
		p = strings.TrimSpace(p)
		if p != "" {
			cleaned = append(cleaned, p)
		}
	}
	return "{" + strings.Join(cleaned, ",") + "}"
}

func PostgresToTags(s string) string {
	s = strings.Trim(s, "{}")
	if s == "" {
		return ""
	}
	parts := strings.Split(s, ",")
	cleaned := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		p = strings.Trim(p, "\"")
		p = strings.ReplaceAll(p, "\\\"", "\"")
		p = strings.TrimSpace(p)
		if p != "" {
			cleaned = append(cleaned, p)
		}
	}
	return strings.Join(cleaned, ", ")
}

func ScanTile(scanner interface{ Scan(dest ...any) error }) (*models.Tile, error) {
	var tile models.Tile
	var tagsStr, vecStr sql.NullString
	var link, contentFile, background sql.NullString

	err := scanner.Scan(
		&tile.ID,
		&tile.Name,
		&tile.Language,
		&tagsStr,
		&tile.Title,
		&tile.HTMLTeaser,
		&tile.Summary,
		&link,
		&tile.Type,
		&contentFile,
		&tile.Visible,
		&tile.Secret,
		&tile.AccentColor,
		&background,
		&vecStr,
		&tile.SortOrder,
		&tile.CreatedAt,
		&tile.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}

	if tagsStr.Valid {
		tile.Tags = PostgresToTags(tagsStr.String)
	} else {
		tile.Tags = ""
	}
	if vecStr.Valid {
		tile.Embedding = StringToVector(vecStr.String)
	}
	if link.Valid {
		tile.Link = link.String
	}
	if contentFile.Valid {
		tile.ContentFile = contentFile.String
	}
	if background.Valid {
		tile.Background = background.String
	}
	tile.Protected = (tile.Secret != "")

	return &tile, nil
}
