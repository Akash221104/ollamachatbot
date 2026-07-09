package com.example.dummy.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.web.reactive.function.client.WebClient;
import java.util.HashMap;
import java.util.Map;

@Service
public class RAGSyncService {

    private final WebClient webClient;
    private final String apiKey;

    private String cachedTenantId = null;

    public RAGSyncService(
            WebClient.Builder webClientBuilder,
            @Value("${rag.url}") String ragUrl,
            @Value("${rag.api-key}") String apiKey) {
        this.webClient = webClientBuilder.baseUrl(ragUrl).build();
        this.apiKey = apiKey;
    }

    /**
     * Lazily resolves the client company's unique tenant UUID from the RAG SaaS platform.
     */
    public synchronized String getTenantId() {
        if (cachedTenantId != null) {
            return cachedTenantId;
        }

        try {
            System.out.println("[RAG Sync] Resolving Tenant UUID from RAG platform using API Key...");
            
            Map<String, Object> response = webClient.get()
                    .uri("/api/tenant/info")
                    .header("Authorization", "Bearer " + apiKey)
                    .accept(MediaType.APPLICATION_JSON)
                    .retrieve()
                    .bodyToMono(Map.class)
                    .block(); // Block safely during lookup operations

            if (response != null && response.containsKey("tenantId")) {
                cachedTenantId = (String) response.get("tenantId");
                System.out.println("[RAG Sync] Resolved Tenant ID successfully: " + cachedTenantId);
                return cachedTenantId;
            }
        } catch (Exception e) {
            System.err.println("[RAG Sync Error] Failed to resolve Tenant UUID from RAG server: " + e.getMessage());
        }
        return null;
    }

    /**
     * Synchronizes a user account to the RAG SaaS platform's database.
     */
    public boolean syncUser(String externalUserId, String username, String email) {
        String tenantId = getTenantId();
        if (tenantId == null) {
            System.err.println("[RAG Sync Error] Aborting sync: Tenant ID unresolved.");
            return false;
        }

        try {
            Map<String, String> payload = new HashMap<>();
            payload.put("tenantId", tenantId);
            payload.put("externalUserId", externalUserId);
            payload.put("username", username);
            payload.put("email", email);

            System.out.println("[RAG Sync] Synchronizing user '" + username + "' (ID: " + externalUserId + ") to RAG platform...");

            Map<String, Object> response = webClient.post()
                    .uri("/api/users/sync")
                    .header("Authorization", "Bearer " + apiKey)
                    .contentType(MediaType.APPLICATION_JSON)
                    .bodyValue(payload)
                    .retrieve()
                    .bodyToMono(Map.class)
                    .block();

            if (response != null && Boolean.TRUE.equals(response.get("success"))) {
                System.out.println("[RAG Sync] User sync successful for: " + username);
                return true;
            }
        } catch (Exception e) {
            System.err.println("[RAG Sync Error] Failed to sync user to RAG server: " + e.getMessage());
        }
        return false;
    }

    /**
     * Requests a short-lived Widget JWT token for loading the chatbot UI.
     */
    public String getWidgetToken(String externalUserId) {
        String tenantId = getTenantId();
        if (tenantId == null) {
            System.err.println("[RAG Sync Error] Aborting widget token generation: Tenant ID unresolved.");
            return null;
        }

        try {
            Map<String, String> payload = new HashMap<>();
            payload.put("tenantId", tenantId);
            payload.put("externalUserId", externalUserId);

            Map<String, Object> response = webClient.post()
                    .uri("/api/widget-token")
                    .header("Authorization", "Bearer " + apiKey)
                    .contentType(MediaType.APPLICATION_JSON)
                    .bodyValue(payload)
                    .retrieve()
                    .bodyToMono(Map.class)
                    .block();

            if (response != null && response.containsKey("widgetToken")) {
                return (String) response.get("widgetToken");
            }
        } catch (Exception e) {
            System.err.println("[RAG Sync Error] Failed to retrieve widget token: " + e.getMessage());
        }
        return null;
    }
}
