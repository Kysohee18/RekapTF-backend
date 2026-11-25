package main

import (
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
)

// errGoogleKeySet menandai JWKS Google yang tidak dapat dipakai.
var errGoogleKeySet = errors.New("set kunci Google tidak dapat dibaca")

type googleJWK struct {
	Kid string `json:"kid"`
	Kty string `json:"kty"`
	Alg string `json:"alg"`
	Use string `json:"use"`
	N   string `json:"n"`
	E   string `json:"e"`
}

type googleJWKS struct {
	Keys []googleJWK `json:"keys"`
}

// parseGoogleJWKS hanya menerima kunci RSA RS256 untuk verifikasi tanda tangan.
func parseGoogleJWKS(payload []byte) (map[string]*rsa.PublicKey, error) {
	var set googleJWKS
	if err := json.Unmarshal(payload, &set); err != nil {
		return nil, fmt.Errorf("%w: %v", errGoogleKeySet, err)
	}
	keys := make(map[string]*rsa.PublicKey, len(set.Keys))
	for _, candidate := range set.Keys {
		if candidate.Kty != "RSA" || candidate.Alg != "RS256" || candidate.Kid == "" {
			continue
		}
		if candidate.Use != "" && candidate.Use != "sig" {
			continue
		}
		key, err := decodeGoogleKey(candidate.N, candidate.E)
		if err != nil {
			continue
		}
		keys[candidate.Kid] = key
	}
	if len(keys) == 0 {
		return nil, errGoogleKeySet
	}
	return keys, nil
}

func decodeGoogleKey(encodedN, encodedE string) (*rsa.PublicKey, error) {
	modulus, err := base64.RawURLEncoding.DecodeString(encodedN)
	if err != nil || len(modulus) < 256 {
		return nil, errGoogleKeySet
	}
	exponent, err := base64.RawURLEncoding.DecodeString(encodedE)
	if err != nil || len(exponent) == 0 || len(exponent) > 4 {
		return nil, errGoogleKeySet
	}
	value := new(big.Int).SetBytes(exponent)
	if !value.IsInt64() || value.Int64() < 3 || value.Int64()%2 == 0 {
		return nil, errGoogleKeySet
	}
	return &rsa.PublicKey{N: new(big.Int).SetBytes(modulus), E: int(value.Int64())}, nil
}
