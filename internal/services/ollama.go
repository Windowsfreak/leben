package services

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/windowsfreak/leben/internal/config"
)

type OllamaService struct {
	cfg    *config.Config
	client *http.Client
}

func NewOllamaService(cfg *config.Config) *OllamaService {
	return &OllamaService{
		cfg: cfg,
		client: &http.Client{
			Timeout: 20 * time.Second,
		},
	}
}

type embedRequest struct {
	Model string `json:"model,omitempty"`
	Input any    `json:"input"`
}

type embedResponse struct {
	Data []struct {
		Embedding []float64 `json:"embedding"`
		Index     int       `json:"index"`
	} `json:"data"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func (s *OllamaService) doEmbedRequest(ctx context.Context, input any, expectedCount int) ([][]float64, error) {
	reqBody, err := json.Marshal(embedRequest{
		Model: s.cfg.Embedding.Model,
		Input: input,
	})
	if err != nil {
		return nil, fmt.Errorf("failed to marshal embed request: %w", err)
	}

	url := fmt.Sprintf("%s/v1/embeddings", strings.TrimRight(s.cfg.Embedding.URL, "/"))
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewBuffer(reqBody))
	if err != nil {
		return nil, fmt.Errorf("failed to create embed request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if apiKey := strings.TrimSpace(s.cfg.Embedding.APIKey); apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}

	resp, err := s.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("embed HTTP request failed: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read embed response body: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("embed returned status %d: %s", resp.StatusCode, string(body))
	}

	var res embedResponse
	if err := json.Unmarshal(body, &res); err != nil {
		return nil, fmt.Errorf("failed to unmarshal embed response: %w", err)
	}

	if res.Error != nil && res.Error.Message != "" {
		return nil, fmt.Errorf("embed API error: %s", res.Error.Message)
	}

	if len(res.Data) == 0 {
		return nil, fmt.Errorf("embed returned empty embeddings")
	}
	if len(res.Data) != expectedCount {
		return nil, fmt.Errorf("embed returned %d embeddings, expected %d", len(res.Data), expectedCount)
	}

	vectors := make([][]float64, expectedCount)
	seen := make([]bool, expectedCount)
	for _, item := range res.Data {
		if item.Index < 0 || item.Index >= expectedCount {
			return nil, fmt.Errorf("embed returned out-of-range index %d (expected 0..%d)", item.Index, expectedCount-1)
		}
		if seen[item.Index] {
			return nil, fmt.Errorf("embed returned duplicate index %d", item.Index)
		}
		if len(item.Embedding) == 0 {
			return nil, fmt.Errorf("embed returned empty vector at index %d", item.Index)
		}
		vectors[item.Index] = item.Embedding
		seen[item.Index] = true
	}

	return vectors, nil
}

func (s *OllamaService) GetEmbedding(ctx context.Context, text string, embedType string) ([]float64, error) {
	prefix := s.cfg.Embedding.DocPrefix
	if embedType == "query" {
		prefix = s.cfg.Embedding.QueryPrefix
	}
	inputText := prefix + text

	vecs, err := s.doEmbedRequest(ctx, inputText, 1)
	if err != nil {
		return nil, err
	}
	return vecs[0], nil
}

func (s *OllamaService) GetEmbeddings(ctx context.Context, texts []string) ([][]float64, error) {
	if len(texts) == 0 {
		return nil, nil
	}

	prefix := s.cfg.Embedding.DocPrefix
	inputs := texts
	if prefix != "" {
		inputs = make([]string, len(texts))
		for i, t := range texts {
			inputs[i] = prefix + t
		}
	}

	return s.doEmbedRequest(ctx, inputs, len(inputs))
}
