package services

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/windowsfreak/leben/internal/config"
	"github.com/windowsfreak/leben/internal/db"
)

func makeTestVector(dim int, scale float64) []float64 {
	vec := make([]float64, dim)
	for i := 0; i < dim; i++ {
		vec[i] = float64(i) * scale
	}
	return vec
}

func TestGetEmbeddingOpenAIFormatAndAuth(t *testing.T) {
	const testKey = "secret-test-key"
	const queryPrefix = "Instruct: Retrieve\nQuery: "

	var gotPath, gotAuth string
	var gotReq embedRequest

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		if err := json.NewDecoder(r.Body).Decode(&gotReq); err != nil {
			t.Fatalf("failed to decode request body: %v", err)
		}

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]any{
				{
					"index":     0,
					"embedding": makeTestVector(db.EmbeddingDim, 0.001),
				},
			},
		})
	}))
	defer ts.Close()

	cfg := &config.Config{}
	cfg.Embedding.URL = ts.URL + "/"
	cfg.Embedding.Model = "harrier-oss-v1-270m"
	cfg.Embedding.APIKey = testKey
	cfg.Embedding.QueryPrefix = queryPrefix
	cfg.Embedding.DocPrefix = ""

	svc := NewOllamaService(cfg)
	vec, err := svc.GetEmbedding(context.Background(), "ETF", "query")
	if err != nil {
		t.Fatalf("GetEmbedding failed: %v", err)
	}

	if gotPath != "/v1/embeddings" {
		t.Errorf("Expected path /v1/embeddings, got %q", gotPath)
	}
	if gotAuth != "Bearer "+testKey {
		t.Errorf("Expected Authorization header %q, got %q", "Bearer "+testKey, gotAuth)
	}
	if gotInput, ok := gotReq.Input.(string); !ok || gotInput != queryPrefix+"ETF" {
		t.Errorf("Expected input %q, got %#v", queryPrefix+"ETF", gotReq.Input)
	}
	if len(vec) != db.EmbeddingDim {
		t.Fatalf("Expected %d elements, got %d", db.EmbeddingDim, len(vec))
	}
	if math.Abs(vec[10]-0.01) > 1e-9 {
		t.Errorf("Expected vec[10] == 0.01, got %f", vec[10])
	}
}

func TestGetEmbeddingsBatchOrderingAndNoAuth(t *testing.T) {
	var gotAuth string
	var gotReq embedRequest

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		if err := json.NewDecoder(r.Body).Decode(&gotReq); err != nil {
			t.Fatalf("failed to decode request body: %v", err)
		}

		// Intentionally return out of order to verify index alignment.
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]any{
				{"index": 1, "embedding": makeTestVector(db.EmbeddingDim, 0.02)},
				{"index": 0, "embedding": makeTestVector(db.EmbeddingDim, 0.01)},
			},
		})
	}))
	defer ts.Close()

	cfg := &config.Config{}
	cfg.Embedding.URL = ts.URL
	cfg.Embedding.Model = "harrier-oss-v1-270m"

	svc := NewOllamaService(cfg)
	vecs, err := svc.GetEmbeddings(context.Background(), []string{"first", "second"})
	if err != nil {
		t.Fatalf("GetEmbeddings failed: %v", err)
	}

	if gotAuth != "" {
		t.Errorf("Expected empty Authorization header, got %q", gotAuth)
	}
	if len(vecs) != 2 {
		t.Fatalf("Expected 2 vectors, got %d", len(vecs))
	}
	if len(vecs[0]) != db.EmbeddingDim || len(vecs[1]) != db.EmbeddingDim {
		t.Fatalf("Expected %d dims, got %d and %d", db.EmbeddingDim, len(vecs[0]), len(vecs[1]))
	}
	if math.Abs(vecs[0][1]-0.01) > 1e-9 {
		t.Errorf("Expected vecs[0][1] == 0.01, got %f", vecs[0][1])
	}
	if math.Abs(vecs[1][1]-0.02) > 1e-9 {
		t.Errorf("Expected vecs[1][1] == 0.02, got %f", vecs[1][1])
	}
}

func TestGetEmbeddingsCountMismatch(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]any{
				{"index": 0, "embedding": makeTestVector(db.EmbeddingDim, 0.01)},
			},
		})
	}))
	defer ts.Close()

	cfg := &config.Config{}
	cfg.Embedding.URL = ts.URL
	cfg.Embedding.Model = "harrier-oss-v1-270m"

	svc := NewOllamaService(cfg)
	if _, err := svc.GetEmbeddings(context.Background(), []string{"a", "b"}); err == nil {
		t.Fatal("Expected error for mismatched embedding count, got nil")
	}
}

func TestVectorToStringEmptyMatchesEmbeddingDim(t *testing.T) {
	if db.EmbeddingDim != 640 {
		t.Fatalf("Expected db.EmbeddingDim == 640, got %d", db.EmbeddingDim)
	}
	vecStr := db.VectorToString(nil)
	trimmed := strings.Trim(vecStr, "[]")
	parts := strings.Split(trimmed, ",")
	if len(parts) != db.EmbeddingDim {
		t.Fatalf("Expected %d zero elements, got %d", db.EmbeddingDim, len(parts))
	}
}
