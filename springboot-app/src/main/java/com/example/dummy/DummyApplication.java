package com.example.dummy;

import com.example.dummy.entity.UserEntity;
import com.example.dummy.repository.UserRepository;
import org.springframework.boot.CommandLineRunner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.security.crypto.password.PasswordEncoder;

@SpringBootApplication
public class DummyApplication {

    public static void main(String[] args) {
        SpringApplication.run(DummyApplication.class, args);
    }

    @Bean
    public CommandLineRunner dataInitializer(UserRepository userRepository, PasswordEncoder passwordEncoder) {
        return args -> {
            // Seed local client database with test users if empty
            if (userRepository.count() == 0) {
                System.out.println("[DB Seed] Seeding client H2 database with test users...");
                
                // Akash - maps to external user ID 101
                UserEntity akash = new UserEntity();
                akash.setUsername("akash");
                akash.setEmail("akash@company.com");
                akash.setPasswordHash(passwordEncoder.encode("password123"));
                akash.setRole("USER");
                akash.setEnabled(true);
                akash.setExternalId("101");
                userRepository.save(akash);

                // Rahul - maps to external user ID 102
                UserEntity rahul = new UserEntity();
                rahul.setUsername("rahul");
                rahul.setEmail("rahul@company.com");
                rahul.setPasswordHash(passwordEncoder.encode("password123"));
                rahul.setRole("USER");
                rahul.setEnabled(true);
                rahul.setExternalId("102");
                userRepository.save(rahul);

                // Admin
                UserEntity admin = new UserEntity();
                admin.setUsername("admin");
                admin.setEmail("admin@company.com");
                admin.setPasswordHash(passwordEncoder.encode("password123"));
                admin.setRole("ADMIN");
                admin.setEnabled(true);
                admin.setExternalId("100");
                userRepository.save(admin);
                
                System.out.println("[DB Seed] Seeding completed!");
            }
        };
    }
}
