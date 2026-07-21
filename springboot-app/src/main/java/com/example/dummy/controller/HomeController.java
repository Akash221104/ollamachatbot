package com.example.dummy.controller;

import com.example.dummy.entity.UserEntity;
import com.example.dummy.repository.UserRepository;
import com.example.dummy.service.RAGSyncService;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.core.Authentication;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;

@Controller
public class HomeController {

    private final UserRepository userRepository;
    private final PasswordEncoder passwordEncoder;
    private final RAGSyncService ragSyncService;
    private final String ragUrl;

    public HomeController(
            UserRepository userRepository,
            PasswordEncoder passwordEncoder,
            RAGSyncService ragSyncService,
            @Value("${rag.url}") String ragUrl) {
        this.userRepository = userRepository;
        this.passwordEncoder = passwordEncoder;
        this.ragSyncService = ragSyncService;
        this.ragUrl = ragUrl;
    }

    @GetMapping("/login")
    public String login() {
        return "login";
    }

    @GetMapping("/register")
    public String registerForm() {
        return "register";
    }

    @PostMapping("/register")
    public String registerUser(
            @RequestParam String username,
            @RequestParam String email,
            @RequestParam String password,
            Model model) {
        
        if (userRepository.findByUsername(username).isPresent()) {
            model.addAttribute("error", "Username already exists.");
            return "register";
        }
        
        if (userRepository.findByEmail(email).isPresent()) {
            model.addAttribute("error", "Email already exists.");
            return "register";
        }

        // 1. Save user locally in H2 database with BCrypt password hash
        UserEntity user = new UserEntity();
        user.setUsername(username.trim());
        user.setEmail(email.trim());
        user.setPasswordHash(passwordEncoder.encode(password));
        user.setRole("USER");
        user.setEnabled(true);
        // Save first to generate local auto-incremented database ID
        user = userRepository.save(user);

        // 2. Map externalId directly to the generated local database ID string
        String generatedExternalId = user.getId().toString();
        user.setExternalId(generatedExternalId);
        userRepository.save(user);

        // 3. Synchronize user to RAG SaaS Platform
        boolean synced = ragSyncService.syncUser(
                user.getExternalId(),
                user.getUsername(),
                user.getEmail()
        );

        if (!synced) {
            System.err.println("[RAG Warning] Created user locally but failed to sync to RAG platform.");
        }

        return "redirect:/login?registered";
    }

    @GetMapping("/")
    public String home(Authentication authentication, Model model) {
        if (authentication == null || !authentication.isAuthenticated()) {
            return "redirect:/login";
        }

        String username = authentication.getName();
        UserEntity user = userRepository.findByUsernameIgnoreCaseOrEmailIgnoreCase(username, username)
                .orElseThrow(() -> new RuntimeException("Logged in user not found in database: " + username));

        // Get the short-lived Widget JWT from Next.js RAG SaaS Platform
        String widgetToken = ragSyncService.getWidgetToken(user.getExternalId());
        
        if (widgetToken == null) {
            // Attempt on-demand synchronization if token resolution failed (could be seeded user)
            System.out.println("[RAG Sync] User '" + username + "' not mapped or token failed. Attempting on-demand sync...");
            boolean synced = ragSyncService.syncUser(
                    user.getExternalId(),
                    user.getUsername(),
                    user.getEmail()
            );
            if (synced) {
                widgetToken = ragSyncService.getWidgetToken(user.getExternalId());
            }
        }
        
        if (widgetToken == null) {
            model.addAttribute("widgetError", "Failed to retrieve secure RAG chatbot token. Please contact administrator.");
        }

        model.addAttribute("username", user.getUsername());
        model.addAttribute("email", user.getEmail());
        model.addAttribute("role", user.getRole());
        model.addAttribute("externalId", user.getExternalId());
        model.addAttribute("widgetToken", widgetToken);
        model.addAttribute("ragUrl", ragUrl);

        return "home";
    }
}
